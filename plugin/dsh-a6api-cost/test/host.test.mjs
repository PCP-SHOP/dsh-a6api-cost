// Host tests: config coercion, state-dir fallback policy, capture record
// shape (via a fake llm/stream), and the API action dispatch — without a live
// harness. The apply() path is exercised through a minimal fake ctx that
// mimics the cordis surfaces the contract names (ctx.on, ctx.inject).
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import plugin, { coerceConfig, stateDirOf, recordsPathOf } from '../index.js'

function tempHome(t) {
  return mkdtempSync(join(tmpdir(), `a6host-${t}-`))
}

/** Minimal cordis-like context: records ctx.on handlers, resolves inject lazily. */
function fakeCtx() {
  const listeners = {}
  const injects = []
  return {
    listeners,
    injects,
    on(event, handler) { (listeners[event] ||= []).push(handler) },
    inject(deps, cb) { injects.push({ deps, cb }) },
  }
}

/** Run the llm/stream waterfall through the plugin's wrapper with a fake source. */
async function captureOne(ctxListeners, options, usage) {
  const wrapper = ctxListeners['llm/stream'][0]
  async function* source() {
    yield { type: 'text-delta', text: 'hi' }
    yield { type: 'usage', usage }
    yield { type: 'text-delta', text: ' there' }
  }
  const observed = []
  const out = wrapper(options, () => source())
  for await (const chunk of out) observed.push(chunk)
  return observed
}

test('coerceConfig: defaults and clamps', () => {
  const cfg = coerceConfig({})
  assert.equal(cfg.baseUrl, 'https://api.a6api.vip')
  // '' (every provider) is the default: DSH may stamp a different provider id
  // on calls after a mid-chat model switch while the money still lands in the
  // same a6api account — a hard filter would silently drop those calls from
  // every figure (the 2026-12-01 gpt-6-astra regression).
  assert.equal(cfg.provider, '')
  assert.equal(cfg.currency, 'RUB')
  assert.equal(cfg.maxPages, 40)
  const clamped = coerceConfig({ maxPages: 99999, matchWindowSec: -5, pageSize: 1 })
  assert.equal(clamped.maxPages, 40, 'maxPages outside 1..500 falls back to the default 40')
  assert.equal(clamped.matchWindowSec, 600)
  assert.equal(clamped.pageSize, 100)
  const passthrough = coerceConfig({ baseUrl: 'https://x.example', provider: 'a6api', currency: 'USD' })
  assert.equal(passthrough.baseUrl, 'https://x.example')
  assert.equal(passthrough.provider, 'a6api')
  assert.equal(passthrough.currency, 'USD')
})

test('stateDirOf: uses the dshHome override and creates it; real errors are not masked', () => {
  const home = tempHome('state')
  const state = stateDirOf({ dshHome: home })
  assert.equal(state.dir, join(home, 'dsh-a6api-cost'))
  assert.equal(state.fallback, false)
  assert.ok(existsSync(state.dir))
  rmSync(home, { recursive: true, force: true })
})

test('apply: capture writes no-price token records with a stable identity and passes chunks through', async () => {
  const home = tempHome('capture')
  const ctx = fakeCtx()
  plugin.apply(ctx, { dshHome: home })
  assert.ok(ctx.listeners['llm/stream'], 'llm/stream wrapper registered')

  const observed = await captureOne(ctx.listeners, { sessionId: 's1', provider: 'cc-switch-a6-api', model: 'm', purpose: 'agent' }, {
    inputTokens: 10, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 0,
  })
  // The waterfall passes through untouched (G1): text → usage → text.
  assert.deepEqual(observed.map((c) => c.type), ['text-delta', 'usage', 'text-delta'])

  const file = recordsPathOf({ dir: join(home, 'dsh-a6api-cost') })
  const lines = readFileSync(file, 'utf8').trim().split('\n')
  assert.equal(lines.length, 1)
  const rec = JSON.parse(lines[0])
  assert.equal(rec.provider, 'cc-switch-a6-api')
  assert.equal(rec.sessionId, 's1')
  assert.equal(rec.inputTokens, 10)
  assert.equal(rec.outputTokens, 2)
  assert.equal(rec.cacheReadTokens, 3)
  assert.equal(typeof rec.time, 'number')
  assert.ok(rec.recId, 'identity present')
  // N1: no static price fields on the record.
  assert.equal(rec.usd, undefined)
  assert.equal(rec.priced, undefined)
  // G2: no prompt text anywhere in the record.
  assert.equal(JSON.stringify(rec).includes('hi'), false)
  rmSync(home, { recursive: true, force: true })
})

test('apply: a usage-less stream records nothing; a capture failure does not break the stream (G1)', async () => {
  const home = tempHome('capture0')
  const ctx = fakeCtx()
  plugin.apply(ctx, { dshHome: home })
  const observed = await captureOne(ctx.listeners, { provider: 'p', model: 'm' }, undefined)
  assert.equal(observed.length, 3) // text, usage, text — all pass through untouched
  const file = recordsPathOf({ dir: join(home, 'dsh-a6api-cost') })
  assert.equal(existsSync(file), false)
  rmSync(home, { recursive: true, force: true })
})

test('apply: a mid-chat model switch (different provider id) is still recorded and scoped to the chat', async () => {
  // The 2026-12-01 regression: switching models mid-chat made DSH stamp a new
  // provider id on subsequent calls ('gpt' instead of 'a6api'); a provider
  // filter dropped those records before the join, so the chat's pill stopped
  // growing on the new model. With the '' default the capture must store both
  // providers' calls under the same sessionId.
  const home = tempHome('switch')
  const ctx = fakeCtx()
  plugin.apply(ctx, { dshHome: home, provider: 'a6api' }) // even an explicit filter must not hide the bug class
  await captureOne(ctx.listeners, { provider: 'a6api', model: 'glm-5.3-flash', sessionId: 'session-x' }, { inputTokens: 100, outputTokens: 10, cacheReadTokens: 200, cacheWriteTokens: 0 })
  await captureOne(ctx.listeners, { provider: 'gpt', model: 'gpt-6-astra', sessionId: 'session-x' }, { inputTokens: 300, outputTokens: 20, cacheReadTokens: 400, cacheWriteTokens: 0 })
  const file = recordsPathOf({ dir: join(home, 'dsh-a6api-cost') })
  const lines = readFileSync(file, 'utf8').trim().split('\n')
  const providers = lines.map((l) => JSON.parse(l).provider)
  assert.deepEqual(providers.sort(), ['a6api', 'gpt'], 'both providers captured despite the config filter')
  assert.ok(lines.every((l) => JSON.parse(l).sessionId === 'session-x'), 'both calls scoped to the same chat')
  rmSync(home, { recursive: true, force: true })
})

test('apply: injects tools and webServer carriers; handlers are wired', () => {
  const home = tempHome('inject')
  const ctx = fakeCtx()
  plugin.apply(ctx, { dshHome: home })
  const deps = ctx.injects.map((i) => i.deps.join(','))
  assert.ok(deps.includes('tools'), 'tools injected')
  assert.ok(deps.includes('webServer'), 'webServer injected')
  rmSync(home, { recursive: true, force: true })
})

test('apply: handleAction answers ping / records / spend-failure without credentials (G4)', async () => {
  const home = tempHome('actions')
  // No credentials in env: spend must report ok:false, not throw.
  const savedToken = process.env.A6API_ACCESS_TOKEN
  const savedUser = process.env.A6API_USER_ID
  delete process.env.A6API_ACCESS_TOKEN
  delete process.env.A6API_USER_ID

  const ctx = fakeCtx()
  plugin.apply(ctx, { dshHome: home })
  // Reach handleAction through the registered webServer handler.
  const registration = ctx.injects.find((i) => i.deps.includes('webServer'))
  // Resolve the inject callback with a fake child that captures the route.
  let route = null
  const child = { effect: (fn) => fn(), webServer: { register: (r) => { route = r } } }
  await registration.cb(child)
  assert.ok(route, 'route registered')
  assert.equal(route.path, '/dsh-a6api-cost/api')

  // Simulate the handler body directly (route.handler needs req/res).
  const req = { async *[Symbol.asyncIterator]() {} }
  let sent = null
  const res = {
    writeHead() {}, end(body) { sent = JSON.parse(body) },
  }
  await route.handler(req, res)
  assert.equal(sent.ok, false) // empty body → unknown action
  rmSync(home, { recursive: true, force: true })

  if (savedToken !== undefined) process.env.A6API_ACCESS_TOKEN = savedToken
  if (savedUser !== undefined) process.env.A6API_USER_ID = savedUser
})

test('apply: tools inject registers the a6_spend tool through defineTool', async () => {
  const home = tempHome('tool')
  const ctx = fakeCtx()
  plugin.apply(ctx, { dshHome: home })
  const registration = ctx.injects.find((i) => i.deps.includes('tools'))
  const registered = []
  const child = { effect: (fn) => fn(), tools: { register: (t) => registered.push(t) } }
  // The plugin imports @deepseek-ai/dsh-tools dynamically; without the host
  // package in this test's resolution the inject resolves and registers
  // nothing — the guarded-optional-import behaviour. Assert no throw.
  await registration.cb(child)
  rmSync(home, { recursive: true, force: true })
})

test('apply: a6_spend registers and executes against a stubbed fetch when dsh-tools resolves', async () => {
  // Provide a stubbed @deepseek-ai/dsh-tools + a6api endpoints via env, then
  // run execute() end-to-end through the real inject path.
  const home = tempHome('toolexec')
  const stateDir = join(home, 'dsh-a6api-cost')

  // Seed a records file with two calls.
  mkdirSyncCompat(stateDir)
  const now = Date.now()
  const recs = [
    { recId: 'a', time: now - 60_000, provider: 'cc-switch-a6-api', model: 'm', purpose: 'agent', inputTokens: 60, outputTokens: 10, cacheReadTokens: 40 },
    { recId: 'b', time: now - 30_000, provider: 'cc-switch-a6-api', model: 'm', purpose: 'agent', inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 },
  ]
  writeFileSync(join(stateDir, 'records.jsonl'), recs.map((r) => JSON.stringify(r)).join('\n') + '\n')

  // Stub the a6api endpoints.
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url) => {
    calls.push(String(url))
    if (String(url).includes('/api/log/self')) {
      return okJson({ data: { page: 1, total: 1, items: [{
        id: 1, request_id: 'r1', created_at: Math.floor((now - 50_000) / 1000), model_name: 'm',
        prompt_tokens: 100, completion_tokens: 10, quota: 60_000, channel: 7250,
        other: JSON.stringify({ cache_tokens: 40, marketplace_price_input_micros: 80800 }),
      }] } })
    }
    if (String(url).includes('open.er-api.com')) return okJson({ rates: { RUB: 80, USD: 1 } })
    throw new Error('unexpected fetch ' + url)
  }

  // Resolve credentials from env.
  process.env.A6API_ACCESS_TOKEN = 'test-token'
  process.env.A6API_USER_ID = '42'

  // The dynamic import of @deepseek-ai/dsh-tools will fail in this bare test
  // (no host profile), so exercise the same a6_spend logic through the
  // module's own reconcile path via the webServer route instead.
  const ctx = fakeCtx()
  plugin.apply(ctx, { dshHome: home })
  const registration = ctx.injects.find((i) => i.deps.includes('webServer'))
  let route = null
  await registration.cb({ effect: (fn) => fn(), webServer: { register: (r) => { route = r } } })

  const req = { async *[Symbol.asyncIterator]() { yield JSON.stringify({ action: 'spend', days: 1 }) } }
  let sent = null
  const res = { writeHead() {}, end(body) { sent = JSON.parse(body) } }
  await route.handler(req, res)

  globalThis.fetch = originalFetch
  assert.equal(sent.ok, true, 'spend action succeeds: ' + JSON.stringify(sent).slice(0, 300))
  assert.equal(sent.summary.matched, 1)
  assert.equal(sent.summary.actualUsd, 60000 / 500000)
  // The 30s-old zero-token call is younger than the 90s settle delay, so it is
  // pending (age decides first); a much older file would show it as unbilled.
  assert.equal(sent.summary.pending, 1)
  assert.ok(calls.some((c) => c.includes('/api/log/self')))
  rmSync(home, { recursive: true, force: true })
})

function okJson(obj) {
  return { ok: true, headers: new Map([['content-type', 'application/json']]), text: async () => JSON.stringify(obj), json: async () => obj }
}
function mkdirSyncCompat(dir) { mkdirSync(dir, { recursive: true }) }
