import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  DEFAULT_TIER,
  DEFAULT_WAIT_SECONDS,
  MAX_WAIT_SECONDS,
  MIN_WAIT_SECONDS,
  STATE_VERSION,
  TIERS,
  WAIT_CHOICES,
  applyPatch,
  clampTier,
  clampWaitSeconds,
  hasOverride,
  isEmptyScope,
  isTier,
  normalizeScope,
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

test('a session with no deviation occupies no space in the file', () => {
  // The whole point of storing only deviations: reading a session back must not
  // create a row for it. 0.2.x wrote one per session and the file grew forever.
  const state = readState(undefined)
  assert.equal(state.sessions.size, 0)
  assert.deepEqual(writeState(state).sessions, {})
  assert.equal(resolveSettings(state, 'never-touched').tier, DEFAULT_TIER)
  assert.equal(writeState(state).sessions['never-touched'], undefined)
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

/* ------------------------------------------------------------------ *
 * The global layer is a default, not a snapshot
 * ------------------------------------------------------------------ */

test('a session with no override follows a later global change', () => {
  // No third layer exists any more: the session reads the global value live.
  let state = applyPatch(readState(undefined), { scope: 'global', tier: 'minimal' })
  assert.equal(resolveSettings(state, 'live').tier, 'minimal')
  state = applyPatch(state, { scope: 'global', tier: 'mandatory' })
  assert.equal(resolveSettings(state, 'live').tier, 'mandatory')
})

test('changing a global default discards every session override', () => {
  let state = seeded()
  assert.equal(state.sessions.size, 1, 'the fixture starts with one override')
  state = applyPatch(state, { scope: 'global', tier: 'mandatory' })
  assert.equal(state.sessions.size, 0, 'the new default governs every session')
  assert.equal(resolveSettings(state, 's1').tier, 'mandatory')
  assert.equal(resolveSettings(state, 's1').sessionTier, false)
})

test('a global patch that changes nothing keeps the session overrides', () => {
  // Re-picking the value already stored must not be read as "reset everything":
  // the click is a no-op for the default, so it cannot silently wipe overrides.
  let state = seeded()
  state = applyPatch(state, { scope: 'global', tier: 'often' })
  assert.equal(state.sessions.size, 1, 'the override survives an unchanged default')
  assert.equal(resolveSettings(state, 's1').tier, 'minimal')

  state = applyPatch(state, { scope: 'global', tier: 'often', waitSeconds: 300 })
  assert.equal(state.sessions.size, 1, 'an identical pair changes nothing either')
})

test('changing only the countdown also discards the overrides', () => {
  let state = seeded()
  state = applyPatch(state, { scope: 'global', waitSeconds: 60 })
  assert.equal(state.sessions.size, 0)
  assert.equal(resolveSettings(state, 's1').waitSeconds, 60)
})

test('clearing the global layer is a change and resets the overrides', () => {
  let state = seeded()
  state = applyPatch(state, { scope: 'global', tier: null, waitSeconds: null })
  assert.equal(state.sessions.size, 0)
  assert.equal(resolveSettings(state, 's1').tier, DEFAULT_TIER)
})

test('a session override written after the reset survives the next global read', () => {
  let state = seeded()
  state = applyPatch(state, { scope: 'global', tier: 'mandatory' })
  state = applyPatch(state, { scope: 'session', sessionId: 's1', tier: 'rarely' })
  assert.equal(resolveSettings(state, 's1').tier, 'rarely')
  assert.equal(resolveSettings(state, 's2').tier, 'mandatory')
})

test('the reset is serialized away: no session rows survive it', () => {
  let state = seeded()
  state = applyPatch(state, { scope: 'global', waitSeconds: 600 })
  const serialized = writeState(state)
  assert.deepEqual(serialized.sessions, {})
  assert.deepEqual(serialized.global, { tier: 'often', waitSeconds: 600 })
})

/* ------------------------------------------------------------------ *
 * Migrating a 0.2.x file
 * ------------------------------------------------------------------ */

test('a 0.2.x pin is dropped, the override it was layered under survives', () => {
  const legacy = {
    version: 2,
    global: { tier: 'often' },
    sessions: {
      pinned: { pin: { tier: 'balanced', waitSeconds: 120 } },
      overriding: { tier: 'minimal', pin: { tier: 'often', waitSeconds: 120 } },
    },
  }
  const state = readState(legacy)
  assert.equal(state.sessions.has('pinned'), false, 'a pin-only row carries no deviation and disappears')
  assert.deepEqual(state.sessions.get('overriding'), { tier: 'minimal' }, 'the real override is kept')
  assert.equal(resolveSettings(state, 'pinned').tier, 'often', 'the dropped row now follows the default')
})

test('a 0.2.x warning preference is dropped from the global layer', () => {
  const state = readState({ version: 2, global: { tier: 'often', warnOnCacheReset: false } })
  assert.deepEqual(state.global, { tier: 'often' })
  assert.equal('warnOnCacheReset' in state.global, false)
  assert.deepEqual(writeState(state).global, { tier: 'often' })
})

test('migrating a legacy file and writing it back removes the dead keys', () => {
  const legacy = {
    version: 2,
    global: { tier: 'often', warnOnCacheReset: true },
    sessions: { a: { pin: { tier: 'balanced' }, tier: 'minimal' }, b: { pin: { waitSeconds: 60 } } },
  }
  const rewritten = writeState(readState(legacy))
  assert.equal(rewritten.version, STATE_VERSION)
  assert.deepEqual(rewritten.global, { tier: 'often' })
  assert.deepEqual(rewritten.sessions, { a: { tier: 'minimal' } })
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

test('the context text states the pending contract without a countdown', () => {
  const text = promptSection('balanced')
  assert.match(text, /ask_user_question/)
  assert.match(text, /pending/)
  assert.match(text, /never blocks/)
  // The countdown is a Host-side timer the agent does not need to know about,
  // and publishing it made an unrelated setting rewrite the prompt.
  assert.doesNotMatch(text, /\d+\s*s\b/, 'no published duration')
  assert.doesNotMatch(text, /second/i, 'no published duration')
})

test('the same level always renders the same text', () => {
  // This is what lets DSH skip the append: an unchanged level must produce a
  // byte-identical contribution, or every turn would append again.
  for (const tier of TIERS) {
    assert.equal(promptSection(tier), promptSection(tier))
  }
})

test('a different level renders a different text', () => {
  const rendered = new Set(TIERS.map(tier => promptSection(tier)))
  assert.equal(rendered.size, TIERS.length, 'each level is distinguishable')
})

test('changing only the countdown leaves the published text alone', () => {
  // This is what keeps the context from being appended on a turn that did not
  // change the policy: DSH compares the rendered text, so an edit that cannot
  // reach the text cannot trigger an injection.
  let state = applyPatch(readState(undefined), { scope: 'global', tier: 'often', waitSeconds: 120 })
  const before = promptSection(resolveSettings(state, 's').tier)
  state = applyPatch(state, { scope: 'global', waitSeconds: 600 })
  const after = promptSection(resolveSettings(state, 's').tier)
  assert.equal(after, before, 'the countdown is not published')
  assert.equal(resolveSettings(state, 's').waitSeconds, 600, 'the timer did move')
})

test('changing the level is what makes the next turn publish again', () => {
  let state = applyPatch(readState(undefined), { scope: 'global', tier: 'balanced' })
  const before = promptSection(resolveSettings(state, 's').tier)
  state = applyPatch(state, { scope: 'session', sessionId: 's', tier: 'mandatory' })
  const after = promptSection(resolveSettings(state, 's').tier)
  assert.notEqual(after, before, 'a level change must re-publish')
})

test('the three rules share one what-you-see / what-it-means shape', () => {
  const rules = promptSection('balanced').split('\n').filter(line => line.startsWith('- **'))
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

test('the context text stays compact enough to append to a conversation', () => {
  // It is now a history message, not a prefix, but it still costs tokens each
  // time the level changes. The first draft was 917 characters.
  for (const tier of TIERS) {
    const text = promptSection(tier)
    assert.ok(text.length < 800, `${tier} text is ${String(text.length)} chars`)
  }
})

test('the pending rule keeps all three of its obligations', () => {
  const pendingRule = promptSection('balanced').split('\n').find(line => line.includes('pending'))
  assert.match(pendingRule, /not permission/i, 'pending is not permission')
  assert.match(pendingRule, /never re-ask/i, 'do not re-ask in the same turn')
  assert.match(pendingRule, /stays answerable/i, 'the question survives the timeout')
})

test('the context text embeds the level policy', () => {
  const text = promptSection('mandatory')
  assert.ok(text.includes(tierPolicy('mandatory')))
})
