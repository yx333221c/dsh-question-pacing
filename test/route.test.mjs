/**
 * Route-contract tests for index.js.
 *
 * `core.js` holds the pure logic; this file pins the Host seams that a DSH
 * upgrade is most likely to move: the route registration shape. DSH 0.3.0-rc.2
 * removed `connection.requestRejection()` and moved route admission into
 * WebServer (`route.auth`, default `required`), so a handler that still calls
 * the old helper would throw on every authenticated request. `apply()` is run
 * against a minimal fake Cordis context that provides only `webServer`; the
 * test fails if the plugin demands a `connection` service or registers without
 * an explicit auth policy.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

const plugin = await import('../index.js')

/**
 * A scratch DSH_HOME. `os.tmpdir()` is the right place normally, but some
 * sandboxed test runners refuse to create directories there (EPERM) while the
 * package directory stays writable, so fall back to a sibling of `test/`.
 */
function scratchHome() {
  try {
    return mkdtempSync(join(tmpdir(), 'qp-route-'))
  } catch {
    // A unique directory directly in the package, removed with the test.
    return mkdtempSync(join(import.meta.dirname, '..', 'qp-route-'))
  }
}

/** A Cordis context just real enough to run apply(). */
function fakeContext() {
  const routes = []
  const injections = []
  return {
    routes,
    injections,
    make() {
      return {
        logger: () => ({ warn() {}, info() {}, debug() {} }),
        on() { return () => {} },
        effect(fn) { const d = fn(); return d },
        get(name) {
          if (name === 'agents') return { list: () => [] }
          return undefined
        },
        inject(names, fn) {
          injections.push(names)
          // Only webServer is composed. If the plugin still asked for
          // `connection`, the destructure would be undefined and the route
          // registration would fail below.
          fn({
            webServer: {
              register(route) { routes.push(route); return () => {} },
            },
          })
        },
      }
    },
  }
}

test('the route is registered on webServer alone, with auth required', async () => {
  const home = scratchHome()
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    const fake = fakeContext()
    plugin.apply(fake.make())
    // The bootstrap is async; give the microtask queue a turn.
    await new Promise(resolve => setTimeout(resolve, 10))

    assert.ok(fake.injections.length > 0, 'apply() asks for a browser lifecycle')
    for (const names of fake.injections) {
      assert.ok(!names.includes('connection'), `connection must not be required (got ${JSON.stringify(names)})`)
    }
    assert.equal(fake.routes.length, 1, 'one route is registered')
    const route = fake.routes[0]
    assert.equal(route.kind, 'exact')
    assert.equal(route.path, '/question-pacing/api/state')
    assert.equal(route.auth, 'required', 'auth is declared explicitly, not left to the default')
    assert.equal(typeof route.handler, 'function')
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    rmSync(home, { recursive: true, force: true })
  }
})

test('the route handler answers GET without touching connection', async () => {
  const home = scratchHome()
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    const fake = fakeContext()
    plugin.apply(fake.make())
    await new Promise(resolve => setTimeout(resolve, 10))
    const route = fake.routes[0]

    const result = await new Promise(resolve => {
      const res = {
        statusCode: 200,
        setHeader() {},
        end(payload) {
          let body
          try { body = payload === undefined ? undefined : JSON.parse(payload) } catch { body = payload }
          resolve({ status: this.statusCode, body })
        },
      }
      const req = { method: 'GET', url: '/question-pacing/api/state', async *[Symbol.asyncIterator]() {} }
      route.handler(req, res)
    })

    assert.equal(result.status, 200)
    assert.equal(result.body.version, 3)
    assert.equal(result.body.effective.tier, 'balanced')
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    rmSync(home, { recursive: true, force: true })
  }
})

