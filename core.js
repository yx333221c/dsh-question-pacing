/**
 * Question pacing — pure state and prompt logic.
 *
 * Everything here is importable by `node --test`: no Cordis, no filesystem, no
 * timers. `index.js` adds the Host seams, `client.js` the browser control.
 *
 * The model is two knobs and a two-level scope:
 *
 * - `tier`        — how freely the agent should ask (5 fixed levels);
 * - `waitSeconds` — how long the question card's countdown runs.
 *
 * Both resolve `session > global`, per knob rather than per object, so a
 * session that only changes its tier keeps following the global countdown.
 *
 * ## Only deviations are stored
 *
 * A scope holds a knob solely when the user picked a value there. Nothing
 * records "what the value happened to be" — that is why the file stays small
 * no matter how many sessions exist. Changing a global default therefore
 * reaches every session that never deviated from it, which is the intended
 * behaviour: the global layer is the default, not a snapshot.
 *
 * Changing a global default additionally discards every session override.
 * The user asked for a new default; keeping per-session copies of the old one
 * would leave sessions disagreeing with the setting they just edited.
 *
 * ## The published text depends on the level alone
 *
 * `promptSection` is contributed as runtime context, which DSH appends to the
 * history only when its text changes. The countdown is deliberately absent
 * from that text: the agent does not need to know how long the card waits,
 * and leaving it out means editing the countdown never rewrites the prompt.
 *
 * @module dsh-question-pacing/core
 */

/** Persisted layout version. A file from another version is normalized, never rejected. */
export const STATE_VERSION = 3

/**
 * The five asking levels, in ascending order of how readily the agent should
 * ask. The ids are stable: they are what the state file stores and what the
 * Client sends back, so renaming one silently resets every saved selection.
 */
export const TIERS = ['minimal', 'rarely', 'balanced', 'often', 'mandatory']

/** Level used when nothing is configured. */
export const DEFAULT_TIER = 'balanced'

/** Countdown choices the composer control offers, in seconds. */
export const WAIT_CHOICES = [30, 60, 120, 300, 600]

/** Countdown used when nothing is configured, in seconds. */
export const DEFAULT_WAIT_SECONDS = 120

/** Lower bound for a stored countdown: below this the user cannot read the card. */
export const MIN_WAIT_SECONDS = 10

/** Upper bound for a stored countdown: the Host timer ceiling is far larger, but a day-long wait is not a countdown. */
export const MAX_WAIT_SECONDS = 7200

/**
 * Whether a value names a known level.
 * @param value - candidate level id.
 * @returns true only for one of {@link TIERS}.
 */
export function isTier(value) {
  return typeof value === 'string' && TIERS.includes(value)
}

/**
 * Coerce a level id, falling back rather than throwing.
 * @param value - candidate level id.
 * @param fallback - level used when the value is unknown.
 * @returns a valid level id.
 */
export function clampTier(value, fallback = DEFAULT_TIER) {
  if (isTier(value)) return value
  return isTier(fallback) ? fallback : DEFAULT_TIER
}

/**
 * Coerce a countdown into the accepted integer range.
 *
 * A numeric string is accepted because the state file is hand-editable and the
 * Client may send a string from an input; everything else falls back.
 * @param value - candidate duration in seconds.
 * @param fallback - duration used when the value is unusable.
 * @returns an integer number of seconds within the accepted range.
 */
export function clampWaitSeconds(value, fallback = DEFAULT_WAIT_SECONDS) {
  const base = toSeconds(fallback) ?? DEFAULT_WAIT_SECONDS
  const seconds = toSeconds(value)
  if (seconds === undefined) return clampRange(base)
  return clampRange(seconds)
}

/** Finite integer seconds, or undefined. */
function toSeconds(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.round(value)
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value.trim())
    if (Number.isFinite(parsed)) return Math.round(parsed)
  }
  return undefined
}

/** Clamp one already-numeric duration into the accepted range. */
function clampRange(seconds) {
  return Math.min(MAX_WAIT_SECONDS, Math.max(MIN_WAIT_SECONDS, seconds))
}

/**
 * Read one scope's stored deviations, dropping anything unset.
 *
 * A knob is stored only when the user picked a value there, which is what keeps
 * "unset follows the global default" recoverable: clearing a knob removes it,
 * it never becomes a stored copy of the current global value.
 * @param value - candidate scope object from JSON.
 * @returns an object with zero, one or both knobs, or undefined when empty.
 */
export function normalizeScope(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const scope = {}
  if (isTier(value.tier)) scope.tier = value.tier
  const seconds = toSeconds(value.waitSeconds)
  if (seconds !== undefined) scope.waitSeconds = clampRange(seconds)
  return Object.keys(scope).length === 0 ? undefined : scope
}

/**
 * Whether one scope carries no deviation.
 * @param scope - normalized scope or undefined.
 * @returns true when the scope changes nothing.
 */
export function isEmptyScope(scope) {
  return scope === undefined
    || (scope.tier === undefined && scope.waitSeconds === undefined)
}

/**
 * Coerce a session identity into a map key.
 *
 * Session ids are opaque branded strings; anything else is unusable and reads
 * as "no session".
 * @param value - candidate session id.
 * @returns the key, or undefined.
 */
export function sessionKeyOf(value) {
  if (typeof value === 'string') return value.trim() === '' ? undefined : value
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return undefined
}

/**
 * Rebuild the state from arbitrary JSON.
 *
 * Never throws and never reports a problem: an unreadable file and a file with
 * nothing configured both mean "defaults", which is the state that cannot
 * surprise the user.
 *
 * A file written by 0.2.x carries two keys this version no longer has: a
 * session `pin` and a `warnOnCacheReset` preference. Both are dropped here, so
 * the first read of an old file cleans it up rather than carrying dead weight
 * forward. Session overrides survive; the pins they were layered under do not,
 * which is the whole point of the change.
 * @param value - parsed JSON, or anything else.
 * @returns `{ version, global, sessions }` with a real `Map`.
 */
export function readState(value) {
  const source = value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {}
  const sessions = new Map()
  const rawSessions = source.sessions !== null && typeof source.sessions === 'object' && !Array.isArray(source.sessions)
    ? source.sessions
    : {}
  for (const [key, scope] of Object.entries(rawSessions)) {
    const normalized = normalizeScope(scope)
    if (normalized === undefined) continue
    sessions.set(key, normalized)
  }
  return {
    version: STATE_VERSION,
    global: normalizeScope(source.global) ?? {},
    sessions,
  }
}

/**
 * Serialize state for disk.
 *
 * Empty scopes are omitted so the file states only real decisions, and a
 * cleared knob leaves no residue. A session with no deviation is absent
 * entirely rather than stored as a copy of the defaults.
 * @param state - read or edited state.
 * @returns plain JSON data.
 */
export function writeState(state) {
  const sessions = {}
  for (const [key, scope] of state.sessions ?? new Map()) {
    if (isEmptyScope(scope)) continue
    sessions[key] = normalizeScope(scope)
  }
  const payload = { version: STATE_VERSION, sessions }
  const global = normalizeScope(state.global)
  if (global !== undefined) payload.global = global
  return payload
}

/**
 * Resolve the effective knobs for one session.
 *
 * A session that stores a value uses it; every knob it does not store follows
 * the global layer; a knob stored in neither falls back to the built-in
 * default. There is no third layer: a session never remembers "the value the
 * default had when I was created", so editing the default is felt by every
 * session that never deviated from it.
 *
 * @param state - current state.
 * @param sessionId - session identity, or undefined for the global view.
 * @returns the effective values plus whether each came from the session.
 */
export function resolveSettings(state, sessionId) {
  const global = normalizeScope(state?.global) ?? {}
  const key = sessionKeyOf(sessionId)
  const session = key === undefined ? undefined : normalizeScope(state?.sessions?.get(key))
  const sessionTier = session?.tier !== undefined
  const sessionWait = session?.waitSeconds !== undefined
  return {
    tier: clampTier(sessionTier ? session.tier : global.tier),
    waitSeconds: clampWaitSeconds(sessionWait ? session.waitSeconds : global.waitSeconds),
    sessionTier,
    sessionWait,
  }
}

/**
 * Whether one session stores any deviation at all.
 * @param state - current state.
 * @param sessionId - session identity.
 * @returns true when the session overrides at least one knob.
 */
export function hasOverride(state, sessionId) {
  const key = sessionKeyOf(sessionId)
  if (key === undefined) return false
  return !isEmptyScope(normalizeScope(state?.sessions?.get(key)))
}

/**
 * Apply one patch to the state, returning the new state.
 *
 * `null` clears a knob. Clearing the last knob drops the session entry, so the
 * session returns to following the global defaults rather than pinning them.
 *
 * A global patch that actually changes the defaults also discards every
 * session deviation. The user just restated what the default should be, so
 * every session has to agree with it — keeping the old per-session values
 * would leave the settings page describing something the sessions ignore.
 * A global patch that changes nothing leaves the session entries alone.
 *
 * @param state - state to copy.
 * @param patch - `{ scope, sessionId, tier, waitSeconds }`; `scope` is 'global' or 'session'.
 * @returns the updated state, or the same state when the patch is unusable.
 */
export function applyPatch(state, patch) {
  if (patch === null || typeof patch !== 'object') return state
  const current = readState(writeState(state))
  if (patch.scope === 'session') {
    const key = sessionKeyOf(patch.sessionId)
    if (key === undefined) return state
    const next = { ...normalizeScope(current.sessions.get(key)) }
    applyKnobs(next, patch)
    if (isEmptyScope(normalizeScope(next))) current.sessions.delete(key)
    else current.sessions.set(key, normalizeScope(next))
    return current
  }
  const next = { ...current.global }
  applyKnobs(next, patch)
  const normalized = normalizeScope(next) ?? {}
  const changed = !sameScope(current.global, normalized)
  current.global = normalized
  if (changed) current.sessions.clear()
  return current
}

/** Write the two knobs a patch names onto one mutable scope object. */
function applyKnobs(scope, patch) {
  if (patch.tier === null) delete scope.tier
  else if (isTier(patch.tier)) scope.tier = patch.tier
  if (patch.waitSeconds === null) delete scope.waitSeconds
  else if (patch.waitSeconds !== undefined) {
    const seconds = toSeconds(patch.waitSeconds)
    if (seconds !== undefined) scope.waitSeconds = clampRange(seconds)
  }
}

/** Whether two normalized scopes hold the same knobs and values. */
function sameScope(a, b) {
  const left = normalizeScope(a) ?? {}
  const right = normalizeScope(b) ?? {}
  return left.tier === right.tier && left.waitSeconds === right.waitSeconds
}

/**
 * The asking policy for one level, as model-facing instruction text.
 *
 * Written in the second person and kept short: this is prepended to every
 * request, so a paragraph that restates the tool schema costs tokens on every
 * step without changing behaviour.
 * @param tier - level id.
 * @returns one paragraph of policy.
 */
export function tierPolicy(tier) {
  switch (clampTier(tier)) {
    case 'minimal':
      return 'The user has set asking to the LOWEST level: do not ask on your own initiative. '
        + 'Ask only when the user explicitly asked to be consulted, or when the next action is irreversible '
        + 'and destructive enough that guessing would be negligence. Otherwise decide, state the assumption you made, and continue.'
    case 'rarely':
      return 'The user has set asking to a LOW level: prefer deciding. '
        + 'Ask only when a missing fact blocks the work and no tool can find it, and only after you have tried to find it. '
        + 'Never ask about style, naming or scope that a sensible default covers.'
    case 'often':
      return 'The user has set asking to a HIGH level: check in on the choices that shape the result. '
        + 'Ask before large, expensive or hard-to-undo work, and whenever two reasonable readings of the request lead to different deliverables. '
        + 'Do not ask about anything you can settle by reading the workspace.'
    case 'mandatory':
      return 'The user has set asking to the HIGHEST level: ask before every step that changes the result. '
        + 'One call may carry several questions. The only exception is an explicit instruction from the user not to ask.'
    default:
      return 'The user has set asking to the MIDDLE level: ask when the answer changes what you build and reading the workspace cannot settle it. '
        + 'Batch related questions into one call, and settle everything else yourself.'
  }
}

/**
 * Build the runtime-context text contributed to one session.
 *
 * This is registered with `systemPrompt.context()`, not `section()`, so DSH
 * appends it to the history as a user message instead of writing it into the
 * system prompt. Two consequences matter:
 *
 * - it lands at the end of the conversation, where the newest instruction
 *   belongs, rather than in the cached prefix;
 * - DSH appends it only when the text changed, so the first turn carries it
 *   once and a later turn carries it again only after the level changed.
 *
 * The countdown is absent on purpose. The agent does not need to know how long
 * the card waits — every value produces the same behaviour — and publishing it
 * would make an unrelated setting rewrite the prompt.
 *
 * The opening sentence does the work the tool description cannot do: it
 * promises the call is bounded, so an agent that avoids `ask_user_question`
 * because a blocking wait looks like a stall has no reason to.
 *
 * The three rules then share one shape — **what you see** → what it means →
 * what to do — because a list whose items are built differently makes the
 * model re-parse each one instead of scanning for the shape it already knows.
 * @param tier - effective level id.
 * @returns the context text.
 */
export function promptSection(tier) {
  return [
    '## Asking the user',
    '',
    '`ask_user_question` never blocks the turn: its card counts down (the user can pause it), so the call always returns.',
    '',
    '- **Answers** → `{"answers": [...]}`, one item per question.',
    '- **`pending`** → the user is away. Not permission, and not a skip. Keep working; never re-ask this turn. '
      + 'The question stays answerable, and a later answer arrives as its own message.',
    '- **Empty `selected`, no `custom`** → the user skipped it. Continue without it; never re-ask.',
    '',
    tierPolicy(tier),
  ].join('\n')
}
