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
 * @module dsh-question-pacing/core
 */

/** Persisted layout version. A file from another version is normalized, never rejected. */
export const STATE_VERSION = 2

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

/**
 * Whether to warn before a mid-session change, defaulting to on.
 *
 * Changing the injection mid-session rewrites the prompt prefix, so DSH's
 * prefix cache misses and the step pays a full re-read. The warning exists
 * because that cost is invisible at the moment of the click.
 */
export const DEFAULT_WARN_ON_RESET = true

/** Lower bound for a stored countdown: below this the user cannot read the card. */
export const MIN_WAIT_SECONDS = 10

/** Upper bound for a stored countdown: the Host timer ceiling is far larger, but a day-long wait is not a countdown. */
export const MAX_WAIT_SECONDS = 7200

/**
 * Whether a write changes the text this plugin injects into the prompt.
 *
 * This is the whole reason the warning exists. DSH caches on the request
 * prefix, and this section sits inside the system prompt — early in the
 * sequence. Rewriting one character of it invalidates the cache from that
 * point on, so a step that would have re-read a cached prefix pays for the
 * whole prefix again. A write that leaves the injected text byte-identical,
 * such as clearing an override back to the value it already resolved to, costs
 * nothing and must not warn.
 *
 * @param before - settings in effect before the write.
 * @param after - settings in effect after the write.
 * @returns whether the injected section text differs.
 */
export function invalidatesPrompt(before, after) {
  return promptSection(before?.tier, before?.waitSeconds) !== promptSection(after?.tier, after?.waitSeconds)
}

/**
 * Decide whether a write needs a cache warning.
 *
 * Two conditions must both hold: the write moves the injected text, and the
 * session is past its first turn. A blank session has no cache to lose, so
 * warning there would train the user to dismiss the dialog.
 *
 * @param before - settings in effect before the write.
 * @param after - settings in effect after the write.
 * @param primed - whether this session already sent a prompt.
 * @returns whether to warn before applying.
 */
export function needsCacheWarning(before, after, primed) {
  return primed === true && invalidatesPrompt(before, after)
}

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
 * Read one scope's stored overrides, dropping anything unset.
 *
 * An override is stored only for a knob the user actually changed, which is
 * what keeps "unset follows the global default" recoverable: clearing a knob
 * removes it, it never becomes a stored copy of the current global value.
 * @param value - candidate scope object from JSON.
 * @returns an object with zero, one or both knobs, or undefined when empty.
 */
export function normalizeScope(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const scope = {}
  if (isTier(value.tier)) scope.tier = value.tier
  const seconds = toSeconds(value.waitSeconds)
  if (seconds !== undefined) scope.waitSeconds = clampRange(seconds)
  // Only a real boolean is stored: `warn` is a preference, and a corrupted
  // value must fall back to the default rather than to `false`.
  if (typeof value.warnOnCacheReset === 'boolean') scope.warnOnCacheReset = value.warnOnCacheReset
  // `pin` freezes what a session resolved to, so a later global change cannot
  // reach into a running conversation. It is read but never merged away.
  const pin = normalizePin(value.pin)
  if (pin !== undefined) scope.pin = pin
  return Object.keys(scope).length === 0 ? undefined : scope
}

/**
 * Read one session's pinned starting values.
 * @param value - candidate pin object.
 * @returns `{tier?, waitSeconds?}`, or undefined when it pins nothing.
 */
function normalizePin(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const pin = {}
  if (isTier(value.tier)) pin.tier = value.tier
  const seconds = toSeconds(value.waitSeconds)
  if (seconds !== undefined) pin.waitSeconds = clampRange(seconds)
  return Object.keys(pin).length === 0 ? undefined : pin
}

/**
 * Whether one scope carries no override.
 * @param scope - normalized scope or undefined.
 * @returns true when the scope changes nothing.
 */
export function isEmptyScope(scope) {
  return scope === undefined
    || (scope.tier === undefined && scope.waitSeconds === undefined
      && scope.warnOnCacheReset === undefined && scope.pin === undefined)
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
 * cleared knob leaves no residue.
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
 * @param state - current state.
 * @param sessionId - session identity, or undefined for the global view.
 * @returns the effective values plus whether each came from the session.
 */
/**
 * Resolve the effective knobs for one session.
 *
 * A session that stores an override uses it. A session that stores a `pin`
 * keeps the values it resolved to when it was pinned, so a later change to the
 * global defaults does not reach back and alter a conversation already in
 * flight — the global layer is the starting point for new sessions, not a
 * lever over running ones.
 *
 * @param state - current state.
 * @param sessionId - session identity, or undefined for the global view.
 * @returns the effective values plus whether each came from the session.
 */
export function resolveSettings(state, sessionId) {
  const global = normalizeScope(state?.global) ?? {}
  const key = sessionKeyOf(sessionId)
  const session = key === undefined ? undefined : normalizeScope(state?.sessions?.get(key))
  const pin = session?.pin
  // A pin supplies the value a session started with; an explicit override on
  // top of it still wins, so pinning never blocks a deliberate change.
  const baseTier = pin?.tier !== undefined ? pin.tier : global.tier
  const baseWait = pin?.waitSeconds !== undefined ? pin.waitSeconds : global.waitSeconds
  const sessionTier = session?.tier !== undefined
  const sessionWait = session?.waitSeconds !== undefined
  return {
    tier: clampTier(sessionTier ? session.tier : baseTier),
    waitSeconds: clampWaitSeconds(sessionWait ? session.waitSeconds : baseWait),
    sessionTier,
    sessionWait,
    pinned: pin !== undefined,
    // A preference, not a knob: it is not scoped per session, so the global
    // value always wins and the composer never shows an override marker for it.
    warnOnCacheReset: typeof global.warnOnCacheReset === 'boolean'
      ? global.warnOnCacheReset
      : DEFAULT_WARN_ON_RESET,
  }
}

/**
 * Whether one session stores any override at all.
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
 * Apply one patch to the state in place, returning the new state.
 *
 * `null` clears a knob. Clearing the last knob drops the session entry, so the
 * session returns to following the global defaults rather than pinning them.
 * @param state - state to copy.
 * @param patch - `{ scope, sessionId, tier, waitSeconds }`; `scope` is 'global' or 'session'.
 * @returns the updated state, or the same state when the patch is unusable.
 */
export function applyPatch(state, patch) {
  if (patch === null || typeof patch !== 'object') return state
  const current = readState(writeState(state))
  const target = patch.scope === 'session' ? normalizeScope(patchTarget(current, patch.sessionId)) : current.global
  if (patch.scope === 'session' && sessionKeyOf(patch.sessionId) === undefined) return state
  const next = { ...target }
  if (patch.tier === null) delete next.tier
  else if (isTier(patch.tier)) next.tier = patch.tier
  if (patch.waitSeconds === null) delete next.waitSeconds
  else if (patch.waitSeconds !== undefined) {
    const seconds = toSeconds(patch.waitSeconds)
    if (seconds !== undefined) next.waitSeconds = clampRange(seconds)
  }
  if (patch.scope === 'session') {
    const key = sessionKeyOf(patch.sessionId)
    if (isEmptyScope(normalizeScope(next))) current.sessions.delete(key)
    else current.sessions.set(key, normalizeScope(next))
    return current
  }
  // The warning preference is deployment-wide: a per-session copy would make
  // the same click warn in one session and not in another for no visible reason.
  if (patch.warnOnCacheReset === null) delete next.warnOnCacheReset
  else if (typeof patch.warnOnCacheReset === 'boolean') next.warnOnCacheReset = patch.warnOnCacheReset
  current.global = isEmptyScope(normalizeScope(next)) ? {} : normalizeScope(next)
  return current
}

/**
 * Whether one session already froze its starting values.
 * @param state - current state.
 * @param sessionId - session identity.
 * @returns true when a pin is stored.
 */
export function hasPin(state, sessionId) {
  const key = sessionKeyOf(sessionId)
  if (key === undefined) return false
  return normalizeScope(state?.sessions?.get(key))?.pin !== undefined
}

/**
 * Record the values a session should keep, so a later global change cannot
 * alter it.
 *
 * A session is pinned the first time it is seen as primed: from then on it
 * holds the values it started with, and the global layer only affects sessions
 * created afterwards. Calling this twice keeps the first pin.
 *
 * @param state - current state.
 * @param sessionId - session identity.
 * @param values - the `{tier, waitSeconds}` the session currently resolves to.
 * @returns the updated state.
 */
export function pinSession(state, sessionId, values) {
  const key = sessionKeyOf(sessionId)
  if (key === undefined) return state
  const current = readState(writeState(state))
  const existing = normalizeScope(current.sessions.get(key))
  if (existing?.pin !== undefined) return current
  const pin = normalizePin({ tier: values?.tier, waitSeconds: values?.waitSeconds })
  if (pin === undefined) return current
  current.sessions.set(key, normalizeScope({ ...existing, pin }))
  return current
}

/** Read the scope a session patch targets. */
function patchTarget(state, sessionId) {
  const key = sessionKeyOf(sessionId)
  return key === undefined ? undefined : state.sessions.get(key)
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
 * Build the prompt section contributed to one session.
 *
 * The opening sentence does the work the native tool description cannot do: it
 * promises the call is bounded, so an agent that avoids `ask_user_question`
 * because a blocking wait looks like a stall has no reason to.
 *
 * The three rules then share one shape — **what you see** → what it means →
 * what to do — because a list whose items are built differently makes the
 * model re-parse each one instead of scanning for the shape it already knows.
 * @param tier - effective level id.
 * @param waitSeconds - effective countdown duration in seconds.
 * @returns the section text.
 */
export function promptSection(tier, waitSeconds) {
  const seconds = clampWaitSeconds(waitSeconds)
  return [
    '## Asking the user',
    '',
    `\`ask_user_question\` never blocks the turn: its card counts down (${String(seconds)}s, user can pause), so the call always returns.`,
    '',
    '- **Answers** → `{"answers": [...]}`, one item per question.',
    '- **`pending`** → the user is away. Not permission, and not a skip. Keep working; never re-ask this turn. '
      + 'The question stays answerable, and a later answer arrives as its own message.',
    '- **Empty `selected`, no `custom`** → the user skipped it. Continue without it; never re-ask.',
    '',
    tierPolicy(tier),
  ].join('\n')
}
