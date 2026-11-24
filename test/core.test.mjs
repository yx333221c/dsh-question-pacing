import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  DEFAULT_TIER,
  DEFAULT_WAIT_SECONDS,
  DEFAULT_WARN_ON_RESET,
  MAX_WAIT_SECONDS,
  MIN_WAIT_SECONDS,
  STATE_VERSION,
  TIERS,
  WAIT_CHOICES,
  applyPatch,
  clampTier,
  clampWaitSeconds,
  hasOverride,
  hasPin,
  invalidatesPrompt,
  isEmptyScope,
  isTier,
  needsCacheWarning,
  normalizeScope,
  pinSession,
  promptSection,
  readState,
  resolveSettings,
  sessionKeyOf,
  tierPolicy,
  writeState,
} from '../core.js'

/** A state with one global value and one session override. */
function seeded() {
  const base = readState({ version: STATE_VERSION, global: { tier: 'often', waitSeconds: 300 } })
  return applyPatch(base, { scope: 'session', sessionId: 's1', tier: 'minimal' })
}

test('the five levels are stable ids in ascending order', () => {
  assert.deepEqual(TIERS, ['minimal', 'rarely', 'balanced', 'often', 'mandatory'])
  assert.equal(DEFAULT_TIER, 'balanced')
  assert.ok(TIERS.includes(DEFAULT_TIER), 'the default level is one of the levels')
})

test('isTier accepts only known ids', () => {
  for (const id of TIERS) assert.equal(isTier(id), true, id)
  for (const value of ['BALANCED', 'loud', '', null, undefined, 3, {}]) assert.equal(isTier(value), false, String(value))
})

test('clampTier falls back rather than throwing', () => {
  assert.equal(clampTier('often'), 'often')
  assert.equal(clampTier('nope'), DEFAULT_TIER)
  assert.equal(clampTier('nope', 'minimal'), 'minimal')
  assert.equal(clampTier('nope', 'also-nope'), DEFAULT_TIER, 'an invalid fallback returns the default')
})

test('the countdown choices are all within the accepted range', () => {
  for (const seconds of WAIT_CHOICES) {
    assert.equal(clampWaitSeconds(seconds), seconds, String(seconds))
  }
  assert.ok(WAIT_CHOICES.includes(DEFAULT_WAIT_SECONDS))
})

test('clampWaitSeconds rounds, coerces numeric strings and clamps', () => {
  assert.equal(clampWaitSeconds(42.4), 42)
  assert.equal(clampWaitSeconds('90'), 90)
  assert.equal(clampWaitSeconds(' 90 '), 90)
  assert.equal(clampWaitSeconds(1), MIN_WAIT_SECONDS, 'below the floor is raised')
  assert.equal(clampWaitSeconds(1e9), MAX_WAIT_SECONDS, 'above the ceiling is lowered')
  assert.equal(clampWaitSeconds('abc'), DEFAULT_WAIT_SECONDS)
  assert.equal(clampWaitSeconds(undefined), DEFAULT_WAIT_SECONDS)
  assert.equal(clampWaitSeconds(null), DEFAULT_WAIT_SECONDS)
  assert.equal(clampWaitSeconds(Number.NaN), DEFAULT_WAIT_SECONDS)
  assert.equal(clampWaitSeconds(Number.POSITIVE_INFINITY), DEFAULT_WAIT_SECONDS)
})

test('clampWaitSeconds honours a usable fallback', () => {
  assert.equal(clampWaitSeconds('abc', 60), 60)
  assert.equal(clampWaitSeconds(undefined, '300'), 300)
  assert.equal(clampWaitSeconds(undefined, 'junk'), DEFAULT_WAIT_SECONDS)
})

test('normalizeScope keeps only known knobs', () => {
  assert.deepEqual(normalizeScope({ tier: 'often', waitSeconds: 60 }), { tier: 'often', waitSeconds: 60 })
  assert.deepEqual(normalizeScope({ tier: 'often', extra: 1 }), { tier: 'often' })
  assert.deepEqual(normalizeScope({ waitSeconds: '45' }), { waitSeconds: 45 })
  assert.equal(normalizeScope({ tier: 'bogus' }), undefined, 'an unknown level is not stored')
  assert.equal(normalizeScope({}), undefined)
  assert.equal(normalizeScope(null), undefined)
  assert.equal(normalizeScope([]), undefined)
  assert.equal(normalizeScope('often'), undefined)
})

test('an empty scope is one that overrides nothing', () => {
  assert.equal(isEmptyScope(undefined), true)
  assert.equal(isEmptyScope({}), true)
  assert.equal(isEmptyScope({ tier: 'often' }), false)
  assert.equal(isEmptyScope({ waitSeconds: 60 }), false)
})

test('sessionKeyOf accepts ids and rejects everything else', () => {
  assert.equal(sessionKeyOf('abc'), 'abc')
  assert.equal(sessionKeyOf('   '), undefined)
  assert.equal(sessionKeyOf(''), undefined)
  assert.equal(sessionKeyOf(7), '7')
  assert.equal(sessionKeyOf(undefined), undefined)
  assert.equal(sessionKeyOf({}), undefined)
})

test('readState on nothing configured yields defaults', () => {
  for (const input of [undefined, null, 0, 'text', [], { sessions: 'nope' }, { global: [] }]) {
    const state = readState(input)
    assert.equal(state.version, STATE_VERSION)
    assert.deepEqual(state.global, {})
    assert.equal(state.sessions.size, 0)
  }
})

test('readState keeps usable sessions and drops empty ones', () => {
  const state = readState({
    version: STATE_VERSION,
    sessions: {
      a: { tier: 'often' },
      b: { tier: 'nope' },
      c: { waitSeconds: 30 },
    },
  })
  assert.deepEqual([...state.sessions.keys()].sort(), ['a', 'c'])
  assert.deepEqual(state.sessions.get('c'), { waitSeconds: 30 })
})

test('readState ignores an older version but still reads its data', () => {
  const state = readState({ version: 1, global: { tier: 'minimal' }, sessions: { s: { tier: 'often' } } })
  assert.equal(state.version, STATE_VERSION)
  assert.deepEqual(state.global, { tier: 'minimal' })
  assert.deepEqual(state.sessions.get('s'), { tier: 'often' })
})

test('writeState omits empty scopes and round-trips', () => {
  const state = seeded()
  const serialized = writeState(state)
  assert.deepEqual(serialized.global, { tier: 'often', waitSeconds: 300 })
  assert.deepEqual(serialized.sessions, { s1: { tier: 'minimal' } })

  const restored = readState(serialized)
  assert.deepEqual(restored.global, state.global)
  assert.deepEqual(restored.sessions.get('s1'), state.sessions.get('s1'))
})

test('writeState writes no global key when nothing is configured', () => {
  const serialized = writeState(readState(undefined))
  assert.equal('global' in serialized, false)
  assert.deepEqual(serialized.sessions, {})
})

test('resolveSettings layers session over global per knob', () => {
  const state = seeded()
  const merged = resolveSettings(state, 's1')
  assert.equal(merged.tier, 'minimal', 'the session level wins')
  assert.equal(merged.waitSeconds, 300, 'an unset countdown follows the global value')
  assert.equal(merged.sessionTier, true)
  assert.equal(merged.sessionWait, false)

  const other = resolveSettings(state, 's2')
  assert.equal(other.tier, 'often')
  assert.equal(other.sessionTier, false)
})

test('resolveSettings falls back to defaults with nothing configured', () => {
  const resolved = resolveSettings(readState(undefined), 'unknown')
  assert.equal(resolved.tier, DEFAULT_TIER)
  assert.equal(resolved.waitSeconds, DEFAULT_WAIT_SECONDS)
  assert.equal(resolved.sessionTier, false)
  assert.equal(resolved.sessionWait, false)
})

test('resolveSettings tolerates a missing session id', () => {
  const state = seeded()
  const resolved = resolveSettings(state, undefined)
  assert.equal(resolved.tier, 'often', 'no session reads the global layer')
  assert.equal(resolved.sessionTier, false)
})

test('hasOverride reports only real session overrides', () => {
  const state = seeded()
  assert.equal(hasOverride(state, 's1'), true)
  assert.equal(hasOverride(state, 's2'), false)
  assert.equal(hasOverride(state, undefined), false)
})

test('applyPatch sets a session override without touching other sessions', () => {
  const state = applyPatch(seeded(), { scope: 'session', sessionId: 's2', waitSeconds: 60 })
  assert.deepEqual(state.sessions.get('s1'), { tier: 'minimal' })
  assert.deepEqual(state.sessions.get('s2'), { waitSeconds: 60 })
})

test('applyPatch leaves the knob it did not name alone', () => {
  const state = applyPatch(seeded(), { scope: 'session', sessionId: 's1', waitSeconds: 30 })
  assert.deepEqual(state.sessions.get('s1'), { tier: 'minimal', waitSeconds: 30 })
})

test('applyPatch with null clears one knob and keeps the other', () => {
  const twice = applyPatch(seeded(), { scope: 'session', sessionId: 's1', waitSeconds: 30 })
  const cleared = applyPatch(twice, { scope: 'session', sessionId: 's1', tier: null })
  assert.deepEqual(cleared.sessions.get('s1'), { waitSeconds: 30 })
})

test('clearing every knob drops the session entry entirely', () => {
  const state = applyPatch(seeded(), { scope: 'session', sessionId: 's1', tier: null })
  assert.equal(state.sessions.has('s1'), false, 'the session falls back to the global layer')
  assert.equal(resolveSettings(state, 's1').tier, 'often')
})

test('applyPatch on the global layer writes the defaults', () => {
  const state = applyPatch(readState(undefined), { scope: 'global', tier: 'mandatory', waitSeconds: 60 })
  assert.deepEqual(state.global, { tier: 'mandatory', waitSeconds: 60 })
  assert.equal(resolveSettings(state, 'anything').tier, 'mandatory')
})

test('clearing the global layer removes both keys', () => {
  const state = applyPatch(seeded(), { scope: 'global', tier: null, waitSeconds: null })
  assert.deepEqual(state.global, {})
  assert.deepEqual(writeState(state).global, undefined)
})

test('applyPatch ignores an unusable patch', () => {
  const before = seeded()
  assert.equal(applyPatch(before, null), before)
  assert.equal(applyPatch(before, undefined), before)
  assert.equal(applyPatch(before, 'nope'), before)
  assert.equal(applyPatch(before, { scope: 'session', tier: 'often' }), before, 'a session patch needs a session')
  const unchanged = applyPatch(before, { scope: 'session', sessionId: 's1', tier: 'bogus' })
  assert.deepEqual(unchanged.sessions.get('s1'), { tier: 'minimal' }, 'an unknown level is not written')
})

test('applyPatch does not mutate the state it was given', () => {
  const before = seeded()
  const snapshot = JSON.stringify(writeState(before))
  applyPatch(before, { scope: 'session', sessionId: 's1', tier: 'mandatory' })
  assert.equal(JSON.stringify(writeState(before)), snapshot)
})

test('applyPatch clamps an out-of-range countdown', () => {
  const state = applyPatch(readState(undefined), { scope: 'global', waitSeconds: 1 })
  assert.equal(state.global.waitSeconds, MIN_WAIT_SECONDS)
})

test('every level has policy text that names it', () => {
  for (const tier of TIERS) {
    const text = tierPolicy(tier)
    assert.ok(text.length > 60, `${tier} has a substantive policy`)
    assert.match(text, /ask/i, `${tier} policy talks about asking`)
  }
})

test('an unknown level falls back to the middle policy', () => {
  assert.equal(tierPolicy('bogus'), tierPolicy(DEFAULT_TIER))
})

test('the prompt section states the countdown and the pending contract', () => {
  const text = promptSection('balanced', 90)
  assert.match(text, /ask_user_question/)
  assert.match(text, /90s/, 'the effective countdown is published')
  assert.match(text, /pending/)
  assert.match(text, /never blocks/)
})

test('the three rules share one what-you-see / what-it-means shape', () => {
  const rules = promptSection('balanced', 120).split('\n').filter(line => line.startsWith('- **'))
  assert.equal(rules.length, 3, 'exactly three rules')
  for (const rule of rules) {
    // Every rule opens with a bold outcome and an arrow, so the model scans one
    // shape three times instead of re-parsing three different sentence types.
    assert.match(rule, /^- \*\*.+?\*\* → /, `rule does not follow the shared shape: ${rule.slice(0, 40)}`)
  }
  assert.match(rules[0], /answers/)
  assert.match(rules[1], /pending/)
  assert.match(rules[2], /selected/)
})

test('the prompt section stays compact enough to sit on every request', () => {
  // It is prepended to every step; past roughly this size the cost stops buying
  // behaviour. The first draft was 917 characters.
  for (const tier of TIERS) {
    const text = promptSection(tier, 120)
    assert.ok(text.length < 800, `${tier} section is ${String(text.length)} chars`)
  }
})

test('the pending rule keeps all three of its obligations', () => {
  const pendingRule = promptSection('balanced', 120).split('\n').find(line => line.includes('pending'))
  assert.match(pendingRule, /not permission/i, 'pending is not permission')
  assert.match(pendingRule, /never re-ask/i, 'do not re-ask in the same turn')
  assert.match(pendingRule, /stays answerable/i, 'the question survives the timeout')
})

test('the prompt section embeds the level policy', () => {
  const text = promptSection('mandatory', 120)
  assert.ok(text.includes(tierPolicy('mandatory')))
})

test('the prompt section clamps a nonsense countdown instead of printing it', () => {
  assert.match(promptSection('balanced', 'junk'), /120s/)
  assert.match(promptSection('balanced', 1), /10s/)
})

/* ------------------------------------------------------------------ *
 * Pinning: a global change must not reach into a running session
 * ------------------------------------------------------------------ */

test('an unpinned session follows the global layer live', () => {
  const state = applyPatch(readState(undefined), { scope: 'global', tier: 'mandatory' })
  assert.equal(resolveSettings(state, 'live').tier, 'mandatory')
})

test('a pinned session keeps its own values when the global default changes', () => {
  let state = readState(undefined)
  state = pinSession(state, 'live', resolveSettings(state, 'live'))
  assert.equal(hasPin(state, 'live'), true)

  state = applyPatch(state, { scope: 'global', tier: 'mandatory', waitSeconds: 600 })
  const live = resolveSettings(state, 'live')
  assert.equal(live.tier, 'balanced', 'the running session is unchanged')
  assert.equal(live.waitSeconds, 120)
  assert.equal(live.pinned, true)
})

test('a session created after the change takes the new global value', () => {
  let state = readState(undefined)
  state = pinSession(state, 'live', resolveSettings(state, 'live'))
  state = applyPatch(state, { scope: 'global', tier: 'mandatory', waitSeconds: 600 })

  const fresh = resolveSettings(state, 'created-later')
  assert.equal(fresh.tier, 'mandatory')
  assert.equal(fresh.waitSeconds, 600)
  assert.equal(fresh.pinned, false)
})

test('pinning twice keeps the first value', () => {
  let state = readState(undefined)
  state = pinSession(state, 'live', { tier: 'balanced', waitSeconds: 120 })
  state = applyPatch(state, { scope: 'global', tier: 'often' })
  state = pinSession(state, 'live', { tier: 'often', waitSeconds: 120 })
  assert.equal(resolveSettings(state, 'live').tier, 'balanced', 'the later pin does not overwrite')
})

test('an explicit session override still beats the pin', () => {
  let state = readState(undefined)
  state = pinSession(state, 'live', resolveSettings(state, 'live'))
  state = applyPatch(state, { scope: 'session', sessionId: 'live', tier: 'minimal' })
  assert.equal(resolveSettings(state, 'live').tier, 'minimal', 'a deliberate change wins over the pin')
  assert.equal(resolveSettings(state, 'live').sessionTier, true)
})

test('pinSession ignores an unusable session id or empty values', () => {
  const state = readState(undefined)
  // An unusable id is returned untouched (same reference, no work done).
  assert.equal(pinSession(state, undefined, { tier: 'often' }), state)
  assert.equal(pinSession(state, '   ', { tier: 'often' }), state)
  // Empty or unusable VALUES leave the state semantically unchanged: no pin.
  for (const values of [{}, undefined, { tier: 'bogus' }, { waitSeconds: 'zzz' }]) {
    const next = pinSession(state, 'live', values)
    assert.equal(hasPin(next, 'live'), false, `values ${JSON.stringify(values)} must not pin`)
    assert.equal(next.sessions.has('live'), false)
  }
})

test('a pin survives a write/read round trip', () => {
  let state = readState(undefined)
  state = pinSession(state, 'live', { tier: 'rarely', waitSeconds: 60 })
  const restored = readState(JSON.parse(JSON.stringify(writeState(state))))
  const resolved = resolveSettings(restored, 'live')
  assert.equal(resolved.tier, 'rarely')
  assert.equal(resolved.waitSeconds, 60)
  assert.equal(resolved.pinned, true)
})

test('a scope holding only a pin is not empty', () => {
  assert.equal(isEmptyScope({ pin: { tier: 'often' } }), false)
})

test('a session with both a pin and an override keeps them separate', () => {
  let state = readState({ version: STATE_VERSION, global: { tier: 'often' } })
  state = pinSession(state, 'live', { tier: 'often', waitSeconds: 120 })
  state = applyPatch(state, { scope: 'session', sessionId: 'live', waitSeconds: 300 })
  const stored = state.sessions.get('live')
  assert.deepEqual(stored.pin, { tier: 'often', waitSeconds: 120 }, 'the pin is untouched')
  assert.equal(stored.waitSeconds, 300, 'the override is separate')
  assert.equal(resolveSettings(state, 'live').waitSeconds, 300)
})

test('a garbage pin is discarded rather than trusted', () => {
  for (const bad of ['x', 42, [], {}, { tier: 'bogus' }, { waitSeconds: 'zzz' }]) {
    const state = readState({ version: STATE_VERSION, sessions: { s: { pin: bad } } })
    const stored = state.sessions.get('s')
    assert.equal(stored?.pin, undefined, `pin ${JSON.stringify(bad)} must not be stored`)
  }
})

test('a different tier or countdown invalidates the prompt', () => {
  const before = { tier: 'balanced', waitSeconds: 120 }
  assert.equal(invalidatesPrompt(before, { tier: 'often', waitSeconds: 120 }), true)
  assert.equal(invalidatesPrompt(before, { tier: 'balanced', waitSeconds: 300 }), true)
})

test('an identical resolution invalidates nothing', () => {
  const before = { tier: 'balanced', waitSeconds: 120 }
  assert.equal(invalidatesPrompt(before, { tier: 'balanced', waitSeconds: 120 }), false)
})

test('the warning needs both a primed session and a changed prompt', () => {
  const before = { tier: 'balanced', waitSeconds: 120 }
  const after = { tier: 'often', waitSeconds: 120 }
  assert.equal(needsCacheWarning(before, after, true), true)
  assert.equal(needsCacheWarning(before, after, false), false, 'a blank session has no cache to lose')
  assert.equal(needsCacheWarning(before, before, true), false, 'no change costs nothing')
  assert.equal(needsCacheWarning(before, after, undefined), false, 'an unknown session is treated as new')
})

test('the warning preference defaults to on', () => {
  assert.equal(DEFAULT_WARN_ON_RESET, true)
  assert.equal(resolveSettings(readState(undefined), 'any').warnOnCacheReset, true)
})

test('the warning preference survives a round trip', () => {
  const state = applyPatch(readState(undefined), { scope: 'global', warnOnCacheReset: false })
  assert.equal(state.global.warnOnCacheReset, false)
  const reloaded = readState(JSON.parse(JSON.stringify(writeState(state))))
  assert.equal(resolveSettings(reloaded, 'any').warnOnCacheReset, false)
})

test('the preference is deployment-wide, never a session override', () => {
  const state = applyPatch(readState(undefined), {
    scope: 'session',
    sessionId: 's1',
    warnOnCacheReset: false,
  })
  assert.equal(state.sessions.has('s1'), false, 'a session patch cannot store the preference')
  assert.equal(resolveSettings(state, 's1').warnOnCacheReset, true, 'it still follows the global value')
})

test('a non-boolean preference falls back to the default, not to false', () => {
  for (const bad of ['false', 0, 1, null, {}, 'yes']) {
    const state = readState({ version: STATE_VERSION, global: { warnOnCacheReset: bad } })
    assert.equal(
      resolveSettings(state, 'x').warnOnCacheReset,
      true,
      `garbage ${JSON.stringify(bad)} must not silently disable the warning`,
    )
  }
})

test('the preference does not disturb the two knobs', () => {
  let state = applyPatch(readState(undefined), { scope: 'global', tier: 'often', waitSeconds: 300 })
  state = applyPatch(state, { scope: 'session', sessionId: 's1', tier: 'minimal' })
  state = applyPatch(state, { scope: 'global', warnOnCacheReset: false })
  const resolved = resolveSettings(state, 's1')
  assert.equal(resolved.tier, 'minimal', 'the session tier survives')
  assert.equal(resolved.waitSeconds, 300, 'the global countdown survives')
  assert.equal(resolved.warnOnCacheReset, false)
  assert.equal(resolved.sessionTier, true, 'the override marker still reflects only the knobs')
})

test('a scope holding only the preference is not an empty override', () => {
  assert.equal(isEmptyScope({ warnOnCacheReset: false }), false)
  assert.equal(isEmptyScope({}), true)
})
