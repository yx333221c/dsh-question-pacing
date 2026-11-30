/**
 * Question pacing — Host half.
 *
 * `ask_user_question` blocks until a human answers, so an unattended session
 * parks forever and the model learns to avoid the tool. This plugin makes the
 * call bounded — when the card's countdown ends the tool returns `pending` —
 * and says so in the prompt, so the tool becomes safe to reach for. A per-session
 * asking level then decides how freely the agent should use it.
 *
 * ## Why a scoped tool instead of a config patch
 *
 * Timed mode is a Cordis row option (`tool-ask-user`'s `mode: timed`), but that
 * row lives inside a shipped preset's `config.plugins` list. Patching it means
 * restating the whole preset declaration, which breaks on the next DSH release.
 * A registration on each Agent's own scope shadows the preset's tool instead:
 * `tools.view()` gives the viewing scope's own layer the last word, and the
 * registration is owned by that Agent, so disposal restores the shipped tool.
 * The same mechanism makes the policy contribution scoped, so it never leaks
 * into Agents the plugin did not install on.
 *
 * ## Why runtime context instead of a prompt section
 *
 * `systemPrompt.section()` writes into the system prompt — the cached prefix of
 * every request. `systemPrompt.context()` instead becomes a user message
 * appended to the history, and `dsh-agent-loop` appends it only when its text
 * differs from the last retained snapshot. That gives the lifetime this plugin
 * wants for free: the first turn carries the policy at the end of the
 * conversation, and a later turn carries it again only after the asking level
 * changed. Nothing is ever rewritten in place, so no prefix cache is lost.
 *
 * The published text depends on the asking level alone. The countdown stays a
 * Host-side timer the agent has no reason to know about.
 *
 * The definition mirrors the shipped timed tool's schema because the
 * `userQuestions` projection decides a call is answerable by looking for the
 * `timeout` parameter in the logged request header. Diverging from that schema
 * would silently make questions unanswerable once the countdown ends.
 *
 * @module dsh-question-pacing
 */

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  DEFAULT_TIER,
  DEFAULT_WAIT_SECONDS,
  TIERS,
  WAIT_CHOICES,
  applyPatch,
  clampWaitSeconds,
  isTier,
  promptSection,
  readState,
  resolveSettings,
  writeState,
} from './core.js'

/** Cordis plugin name. */
export const name = 'question-pacing'

/** The tool registry is required; every other seam is optional through `ctx.get`. */
export const inject = ['tools']

/** Model-facing tool name this plugin shadows. */
const TOOL_NAME = 'ask_user_question'

/**
 * Runtime-context contribution name.
 *
 * A stable name is what keeps a reinstall from duplicating the entry, and what
 * lets a scoped registration shadow a global one in the same assembly.
 */
const CONTEXT_NAME = 'question-pacing:policy'

/**
 * Placement among the other runtime contexts.
 *
 * `CONTEXT_ORDERS` runs 100–210 (working directory, sandbox and approval
 * policy, subagent delegation, process paths). Asking policy is an instruction
 * rather than a fact about the environment, so it goes after all of them; the
 * value is high and fixed rather than derived, because a context position is
 * not part of the published `PromptContextOrderName` set.
 */
const CONTEXT_ORDER = 900

const STATE_FILE = 'question-pacing.json'
const ROUTE_BASE = '/question-pacing/api'
const MAX_BODY_BYTES = 64 * 1024

/**
 * Instruction carried by the pending result.
 *
 * It is a field of the value rather than prose beside it because the recorded
 * result is read back as one JSON object: the `userQuestions` projection reads
 * `pending === true` to keep the question answerable, and the model reads
 * `message` to know what to do next.
 */
const PENDING_NOTICE = 'The countdown ended before the user answered: the user has not replied yet. '
  + 'This is pending, not a skipped answer and not permission. '
  + 'Continue the work that does not depend on this answer. '
  + 'The question stays answerable; any reply arrives later as its own message. '
  + 'Do not repeat the same question in this turn.'

/** Absolute path of the persisted state file. */
function statePath() {
  const home = process.env.DSH_HOME
  const root = typeof home === 'string' && home.trim() !== '' ? home : join(homedir(), '.dsh')
  return join(root, STATE_FILE)
}

/**
 * Replace the state file atomically, so an interrupted write cannot leave a
 * half-written scope behind.
 * @param state - state to persist.
 */
async function persist(state) {
  const target = statePath()
  await mkdir(dirname(target), { recursive: true })
  const temporary = `${target}.${randomUUID()}.tmp`
  await writeFile(temporary, `${JSON.stringify(writeState(state), null, 2)}\n`, 'utf8')
  await rename(temporary, target)
}

/** Read persisted state, treating absence or corruption as "nothing configured". */
async function load() {
  try {
    return readState(JSON.parse(await readFile(statePath(), 'utf8')))
  } catch {
    return readState(undefined)
  }
}

/** The model-facing description. Mirrors the shipped timed description. */
const TOOL_DESCRIPTION = 'Ask the user a concise question when you need confirmation, a choice, or missing information '
  + 'and the answer changes what you do next. This call never blocks indefinitely: the question card counts down, '
  + 'and when the countdown ends the result is `{"pending": true, ...}`, meaning the user has not replied yet. '
  + 'A pending result is not permission and not a skipped answer: keep working on what does not depend on it. '
  + 'An answer item with empty `selected` and no `custom` means the user skipped that question: continue without it, '
  + 'do not ask it again, and do not treat the skip as permission.'

/**
 * The parameter schema.
 *
 * `questions` matches the shipped tool so the projection can read a call back;
 * `timeout` must be present for the same reason — it is the marker that makes a
 * question answerable after the foreground wait ends.
 * @param defaultSeconds - default foreground wait shown to the model.
 * @returns an object-rooted JSON Schema.
 */
function toolParameters(defaultSeconds) {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['questions'],
    properties: {
      questions: {
        type: 'array',
        description: 'Questions to ask the user.',
        items: {
          type: 'object',
          additionalProperties: true,
          properties: {
            id: { type: 'string', description: 'Stable id for this question; echoed in the answer.' },
            question: { type: 'string', description: 'The specific question to ask the user.' },
            header: { type: 'string', description: 'Optional short heading, such as "Confirm" or "Choose mode".' },
            options: {
              type: 'array',
              description: 'Optional choices. Put a recommended one first and append "(Recommended)" to its label.',
              items: {
                type: 'object',
                additionalProperties: true,
                properties: {
                  label: { type: 'string', description: 'Short user-facing option label.' },
                  description: { type: 'string', description: 'One sentence explaining the tradeoff or impact.' },
                },
              },
            },
            multi_select: { type: 'boolean', description: 'Whether more than one option may be selected.' },
          },
        },
      },
      timeout: {
        type: 'integer',
        description: `Wait seconds for the whole batch (default ${String(defaultSeconds)}); omit unless the user named a duration. Use -1 only when work genuinely cannot continue without an answer.`,
      },
    },
  }
}

/** The canonical output schema: either an answer batch or the pending notice. */
const TOOL_OUTPUT_SCHEMA = {
  oneOf: [
    {
      type: 'object',
      additionalProperties: false,
      required: ['pending', 'callId', 'message'],
      properties: {
        pending: { type: 'boolean', enum: [true] },
        callId: { type: 'string' },
        message: { type: 'string' },
      },
    },
    {
      type: 'object',
      additionalProperties: false,
      required: ['answers'],
      properties: {
        answers: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['id', 'selected'],
            properties: {
              id: { type: 'string' },
              selected: { type: 'array', items: { type: 'string' } },
              custom: { type: 'string' },
            },
          },
        },
      },
    },
  ],
}

/**
 * Copy the service's answer arrays into a detached model-facing payload.
 * @param result - answer batch from the user-questions service.
 * @returns the model-facing value.
 */
function answerResult(result) {
  return {
    answers: (result?.answers ?? []).map(answer => ({
      id: String(answer.id),
      selected: [...(answer.selected ?? [])].map(String),
      ...answer.custom === undefined ? {} : { custom: String(answer.custom) },
    })),
  }
}

/**
 * Read one question list, dropping entries the tool cannot use.
 *
 * The service validates the rest; this only guarantees that every question has
 * the two fields its own error messages would otherwise fail on much later.
 * @param value - model-supplied `questions` argument.
 * @returns service-shaped questions.
 */
function normalizeQuestions(value) {
  if (!Array.isArray(value)) return []
  const questions = []
  for (const entry of value) {
    if (entry === null || typeof entry !== 'object') continue
    if (typeof entry.id !== 'string' || entry.id === '') continue
    if (typeof entry.question !== 'string' || entry.question.trim() === '') continue
    questions.push({
      id: entry.id,
      question: entry.question,
      ...typeof entry.header === 'string' ? { header: entry.header } : {},
      ...Array.isArray(entry.options)
        ? {
          options: entry.options
            .filter(option => option !== null && typeof option === 'object' && typeof option.label === 'string')
            .map(option => ({
              label: option.label,
              ...typeof option.description === 'string' ? { description: option.description } : {},
            })),
        }
        : {},
      ...entry.multi_select === true ? { multiSelect: true } : {},
    })
  }
  return questions
}

/**
 * Register the plugin.
 * @param ctx - Host context of the plugin row.
 */
export function apply(ctx) {
  let state = readState(undefined)
  let ready = false
  /** @type {Map<string, () => void>} */
  const installed = new Map()
  /** @type {Set<() => void>} */
  const retired = new Set()
  const logger = ctx.logger?.(name)

  /** Session identity one Agent's settings resolve against. */
  const sessionIdOf = agent => (typeof agent?.id === 'string' ? agent.id : undefined)

  /** Effective settings for one Agent. */
  const settingsOf = agent => resolveSettings(state, sessionIdOf(agent))

  /** Release every per-Agent install this plugin owns. */
  const retireAll = () => {
    for (const dispose of [...retired]) {
      try {
        dispose()
      } catch {}
    }
    retired.clear()
    installed.clear()
  }

  // Owned twice on purpose: an Agent's disposal unwinds its own registration,
  // and disabling the plugin must also lift it from Agents still running.
  ctx.effect(() => () => retireAll())

  /**
   * Install this plugin's two contributions on one Agent's own scope.
   *
   * Both read live settings when used — the context text is a provider
   * function and the tool's default wait is read per call — so a settings
   * change takes effect at the next step without reinstalling anything.
   *
   * The policy goes in as runtime context, not as a prompt section: DSH
   * appends context to the history as a user message and skips the append when
   * the text is unchanged, so the first turn carries it and a later turn
   * carries it again only after the level changed. A system-prompt section
   * would instead sit in the cached prefix and be rewritten in place.
   * @param agent - live Agent.
   * @returns a disposer, or undefined when nothing was installed.
   */
  const install = agent => {
    /** @type {Array<() => void>} */
    const disposers = []
    try {
      // Asking policy: scoped to this Agent, so the global prompt is untouched.
      const systemPrompt = agent.ctx.get('systemPrompt')
      if (systemPrompt !== undefined) {
        disposers.push(systemPrompt.context({
          name: CONTEXT_NAME,
          order: CONTEXT_ORDER,
          text: () => promptSection(settingsOf(agent).tier),
        }))
      }

      // Timed tool: shadows the preset's blocking definition for this Agent.
      disposers.push(agent.ctx.tools.register({
        name: TOOL_NAME,
        description: TOOL_DESCRIPTION,
        get parameters() {
          return toolParameters(settingsOf(agent).waitSeconds)
        },
        output: {
          schema: TOOL_OUTPUT_SCHEMA,
          render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
        },
        execute: async (args, exec) => {
          const questions = normalizeQuestions(args?.questions)
          if (questions.length === 0) throw new Error('ask_user_question requires at least one question')
          const ids = new Set()
          for (const question of questions) {
            if (ids.has(question.id)) {
              throw new Error(`question id ${JSON.stringify(question.id)} must be unique within one call`)
            }
            ids.add(question.id)
          }
          const owner = exec.agent
          if (owner === undefined) throw new Error('ask_user_question requires a live agent')
          const userQuestions = agent.ctx.get('userQuestions')
          if (userQuestions === undefined) throw new Error('no user-questions service is composed')
          const settings = settingsOf(agent)
          // -1 is the model's own opt-in to a blocking call; every other value
          // is a positive wait, and anything unusable falls back to the setting.
          const requested = typeof args?.timeout === 'number' ? Math.round(args.timeout) : undefined
          const seconds = requested === -1
            ? -1
            : clampWaitSeconds(requested ?? settings.waitSeconds, settings.waitSeconds)
          const request = { questions, agent: owner, signal: exec.signal }
          if (seconds === -1) {
            return answerResult(await userQuestions.ask({ ...request, wait: { callId: exec.callId } }))
          }
          const result = await userQuestions.askTimed({ ...request, agent: owner }, exec.callId, seconds * 1000)
          if (result?.pending === true) {
            return { pending: true, callId: String(result.callId), message: PENDING_NOTICE }
          }
          return answerResult(result)
        },
      }))
    } catch (error) {
      for (const release of disposers.reverse()) {
        try {
          release()
        } catch {}
      }
      logger?.warn('could not install question pacing on agent %s: %o', String(agent?.id), error)
      return undefined
    }

    let disposed = false
    const dispose = () => {
      if (disposed) return
      disposed = true
      for (const release of disposers.reverse()) {
        try {
          release()
        } catch {}
      }
      retired.delete(dispose)
    }
    retired.add(dispose)
    return dispose
  }

  /** Apply the current install to one Agent, replacing an earlier one. */
  const applyTo = agent => {
    const previous = installed.get(agent.id)
    installed.delete(agent.id)
    if (previous !== undefined) {
      retired.delete(previous)
      try {
        previous()
      } catch {}
    }
    const dispose = install(agent)
    if (dispose !== undefined) installed.set(agent.id, dispose)
  }

  ctx.on('agent/created', ({ agent }) => {
    if (ready) applyTo(agent)
  })

  ctx.on('agent/disposed', ({ agent }) => {
    const dispose = installed.get(agent.id)
    if (dispose === undefined) return
    installed.delete(agent.id)
    retired.delete(dispose)
    try {
      dispose()
    } catch {}
  })

  void (async () => {
    state = await load()
    ready = true
    const agents = ctx.get('agents')
    if (agents === undefined) return
    for (const agent of agents.list()) applyTo(agent)
  })()

  // The route is its own lifecycle: `webServer` and `connection` may activate
  // after this row, so waiting on them keeps the control working either way.
  ctx.inject(['webServer', 'connection'], browser => {
    const { webServer, connection } = browser

    /** Answer an unauthenticated or foreign request; true when it was rejected. */
    const rejected = (req, res) => {
      const rejection = connection.requestRejection(req)
      if (rejection === undefined) return false
      res.statusCode = rejection
      res.end()
      return true
    }

    const sendJson = (res, status, body) => {
      res.statusCode = status
      res.setHeader('content-type', 'application/json; charset=utf-8')
      res.setHeader('cache-control', 'no-store')
      res.end(JSON.stringify(body))
    }

    const readJsonBody = async req => {
      const chunks = []
      let bytes = 0
      for await (const chunk of req) {
        bytes += chunk.length
        if (bytes > MAX_BODY_BYTES) throw new Error('request body is too large')
        chunks.push(chunk)
      }
      return JSON.parse(Buffer.concat(chunks).toString('utf8'))
    }

    /** Query parameter that scopes a read or write to one session. */
    const sessionParam = req => {
      const value = new URL(String(req.url), 'http://localhost').searchParams.get('session')
      return value === null || value === '' ? undefined : value
    }

    /** The whole configurable surface, as the Client renders it. */
    const view = sessionId => {
      const sessions = {}
      for (const [key, scope] of state.sessions) sessions[key] = scope
      return {
        version: state.version,
        global: state.global,
        sessions,
        // The Client has to answer "what would this session resolve to after
        // the patch" before it writes, which needs the global layer it falls
        // back to — not just the already-resolved value.
        effective: {
          ...resolveSettings(state, sessionId),
          globalTier: isTier(state.global?.tier) ? state.global.tier : DEFAULT_TIER,
          globalWait: clampWaitSeconds(state.global?.waitSeconds, DEFAULT_WAIT_SECONDS),
        },
        choices: {
          tiers: TIERS,
          waitSeconds: WAIT_CHOICES,
          defaults: { tier: DEFAULT_TIER, waitSeconds: DEFAULT_WAIT_SECONDS },
        },
      }
    }
    ctx.effect(() => webServer.register({
      kind: 'exact',
      path: `${ROUTE_BASE}/state`,
      handler: async (req, res) => {
        if (rejected(req, res)) return

        if (req.method === 'GET') {
          sendJson(res, 200, view(sessionParam(req)))
          return
        }

        if (req.method === 'PUT') {
          let body
          try {
            body = await readJsonBody(req)
          } catch (error) {
            sendJson(res, 400, { error: 'invalid body', detail: String(error) })
            return
          }
          const previous = state
          const next = applyPatch(state, body?.patch)
          state = next
          try {
            await persist(next)
          } catch (error) {
            state = previous
            sendJson(res, 500, { error: 'could not save question pacing', detail: String(error) })
            return
          }
          sendJson(res, 200, { ok: true, ...view(sessionParam(req) ?? body?.sessionId) })
          return
        }

        res.statusCode = 405
        res.setHeader('allow', 'GET, PUT')
        res.end()
      },
    }), `question-pacing: ${ROUTE_BASE}/state`)
  })
}
