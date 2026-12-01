// Engine tests: signature, join, regression on seq-reuse, settlement window,
// classification, quota/tariff parsing, FX cache. Ported from the standalone
// CLI suite (13 tests) and extended for the engine module's new seams.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  QUOTA_PER_USD, normalizeLogItem, signatureOfRecord, joinRecords,
  readRecords, resolveRates, summarize, fetchLogItems,
} from '../lib/engine.js'

const tmp = (t) => mkdtempSync(join(tmpdir(), `a6rec-${t}-`))

// ── fixtures ────────────────────────────────────────────────────────────────

function rawLog(overrides = {}) {
  return {
    id: 1, request_id: 'r1', created_at: 1000, model_name: 'm',
    prompt_tokens: 100, completion_tokens: 10, quota: 500000,
    channel: 7250, channel_name: 'seller',
    other: JSON.stringify({
      cache_tokens: 40,
      marketplace_listing_id: 55187,
      marketplace_price_input_micros: 80800,
      marketplace_price_output_micros: 323200,
      marketplace_price_cache_read_micros: 1616,
    }),
    ...overrides,
  }
}

function record(overrides = {}) {
  return {
    recId: 'rec1', time: 900_000, provider: 'cc-switch-a6-api', model: 'm',
    inputTokens: 60, outputTokens: 10, cacheReadTokens: 40,
    ...overrides,
  }
}

// ── signature ───────────────────────────────────────────────────────────────

test('signature: a6api prompt is the DSH input+cache total', () => {
  const sig = signatureOfRecord(record())
  assert.deepEqual(sig, { prompt: 100, completion: 10, cache: 40 })
})

// ── quota / normalize ───────────────────────────────────────────────────────

test('normalizeLogItem: quota is 1/500000 USD and tariffs are per million', () => {
  const item = normalizeLogItem(rawLog())
  assert.equal(item.usd, 1)
  assert.equal(item.tariff.inputPerM, 0.0808)
  assert.equal(item.tariff.outputPerM, 0.3232)
  assert.equal(item.tariff.cacheReadPerM, 0.001616)
  assert.equal(item.listing, 55187)
  assert.equal(item.cache, 40)
})

test('normalizeLogItem: a malformed `other` degrades to zero tariffs, never throws', () => {
  const item = normalizeLogItem(rawLog({ other: '{broken' }))
  assert.deepEqual(item.tariff, { inputPerM: 0, outputPerM: 0, cacheReadPerM: 0 })
  assert.equal(item.cache, 0)
})

// ── join ────────────────────────────────────────────────────────────────────

test('joins a record to its billing row', () => {
  // a6api stamps created_at in unix SECONDS; a record's time is epoch ms.
  const logs = [normalizeLogItem(rawLog({ created_at: 905 }))]
  const joined = joinRecords([record()], logs, { nowMs: 1_100_000 })
  assert.equal(joined.pairs.length, 1)
  assert.equal(joined.pairs[0].log.requestId, 'r1')
})

test('one-to-one: a billing row is never reused', () => {
  const logs = [normalizeLogItem(rawLog())]
  const joined = joinRecords([record(), record({ recId: 'rec2', time: 900_500 })], logs, { nowMs: 1_100_000 })
  assert.equal(joined.pairs.length, 1)
  assert.equal(joined.unmatchedRecords.length, 1)
})

test('regression: seq is a per-process counter and must not dedupe distinct records', () => {
  // Two distinct calls with the SAME seq (host restarted between them) and
  // distinct rows: both must join.
  const logs = [
    normalizeLogItem(rawLog({ request_id: 'r1', created_at: 901, prompt_tokens: 100, completion_tokens: 10, quota: 100 })),
    normalizeLogItem(rawLog({ request_id: 'r2', created_at: 902, prompt_tokens: 200, completion_tokens: 20, quota: 200 })),
  ]
  const recs = [record(), record({ recId: 'rec2', seq: 0, inputTokens: 160, outputTokens: 20, cacheReadTokens: 40 })]
  recs[0].seq = recs[1].seq = 0
  const joined = joinRecords(recs, logs, { nowMs: 1_100_000 })
  assert.equal(joined.pairs.length, 2)
})

test('cache mismatch ranks below an exact triple when both fit the window', () => {
  const logs = [
    // The mismatched row settles EARLIER (delta 0.05s) than the exact one (0.4s):
    // pure distance alone would pick the mismatch, the cache triple outranks it.
    // Note: 0.05 must clear the -30s slack, both far inside the 600s window.
    normalizeLogItem(rawLog({ request_id: 'rcache-mismatch', other: JSON.stringify({ cache_tokens: 0 }), created_at: 900.05 })),
    normalizeLogItem(rawLog({ request_id: 'rexact', created_at: 900.6 })),
  ]
  const joined = joinRecords([record()], logs, { nowMs: 1_100_000 })
  assert.equal(joined.pairs[0].log.requestId, 'rexact')
  assert.equal(joined.pairs[0].cacheMatch, true)
})

test('settlement window: a row younger than the delay is pending, not missing', () => {
  const nowMs = 1_000_000_000
  const joined = joinRecords(
    [record({ time: nowMs - 10_000 })],
    [],
    { nowMs, settleDelaySec: 90 },
  )
  assert.equal(joined.pendingRecords.length, 1)
  assert.equal(joined.unmatchedRecords.length, 0)
})

test('pending is decided by age alone: a young call with no row yet is waited for', () => {
  const nowMs = 1_000_000_000
  const joined = joinRecords(
    [record({ time: nowMs - 200_000 })],
    [],
    { nowMs, settleDelaySec: 90 },
  )
  assert.equal(joined.unmatchedRecords.length, 1)
})

test('a zero-token record is "never billed", not a reconciliation gap', () => {
  const nowMs = 1_000_000_000
  const joined = joinRecords([record({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, time: nowMs - 500_000 })], [], { nowMs })
  assert.equal(joined.unbilledRecords.length, 1)
  assert.equal(joined.unmatchedRecords.length, 0)
})

test('orphans are billing rows with no DSH record', () => {
  const logs = [normalizeLogItem(rawLog()), normalizeLogItem(rawLog({ request_id: 'r-orphan', prompt_tokens: 999 }))]
  const joined = joinRecords([record()], logs, { nowMs: 900_000 })
  assert.equal(joined.orphanLogs.length, 1)
  assert.equal(joined.orphanLogs[0].requestId, 'r-orphan')
})

// ── records file ────────────────────────────────────────────────────────────

test('readRecords: provider filter, malformed lines skipped, sorted by time', () => {
  const dir = tmp('records')
  const file = join(dir, 'records.jsonl')
  writeFileSync(file, [
    JSON.stringify(record({ recId: 'a', provider: 'cc-switch-a6-api', time: 3 })),
    'not json',
    JSON.stringify({ garbage: true, time: 'nope' }),
    JSON.stringify(record({ recId: 'b', provider: 'other', time: 2 })),
    '',
    JSON.stringify(record({ recId: 'c', time: 1 })),
  ].join('\n'))
  const all = readRecords(file)
  assert.equal(all.length, 3) // a, b, c — garbage lines skipped
  assert.equal(all[0].recId, 'c', 'sorted by time ascending')
  const filtered = readRecords(file, { provider: 'cc-switch-a6-api' })
  assert.equal(filtered.length, 2) // 'a' + 'c' (the record() default provider)
  rmSync(dir, { recursive: true, force: true })
})

// ── summarize ───────────────────────────────────────────────────────────────

test('summarize: totals, factor, and per-channel split', () => {
  const logs = [
    normalizeLogItem(rawLog({ request_id: 'r1', quota: 100_000, created_at: 900.5 })),
    normalizeLogItem(rawLog({ request_id: 'r2', quota: 200_000, created_at: 900.6 })),
  ]
  const recs = [record(), record({ recId: 'rec2', usd: 0.5 })]
  const joined = joinRecords(recs, logs, { nowMs: 1_100_000 })
  const summary = summarize(joined.pairs, {
    rates: { RUB: 80, USD: 1 }, currency: 'RUB',
    records: recs, logs, pendingRecords: joined.pendingRecords,
    unmatchedRecords: joined.unmatchedRecords,
    unbilledRecords: joined.unbilledRecords,
    orphanLogs: joined.orphanLogs,
  })
  assert.equal(summary.matched, 2)
  assert.ok(Math.abs(summary.actualUsd - 0.6) < 1e-9)
  assert.equal(summary.estUsd, 0.5)
  assert.ok(summary.factor > 0)
  assert.ok(Math.abs(summary.actualCurrency - 48) < 1e-9)
  assert.equal(summary.byTariff.length, 1)
  assert.equal(summary.byTariff[0].channel, 7250)
})

// ── fetchLogItems / cache ───────────────────────────────────────────────────

test('fetchLogItems: incremental walk stops at a fully-cached page and the cache key is request_id', async () => {
  const dir = tmp('logcache')
  const cacheFile = join(dir, 'log-items.json')
  const item = normalizeLogItem(rawLog())
  writeFileSync(cacheFile, JSON.stringify([item]))

  let pages = 0
  const client = {
    async logPage() {
      pages++
      return { page: 1, total: 5, items: [rawLog()] } // same row again → nothing fresh
    },
  }
  const result = await fetchLogItems(client, { cacheFile, maxPages: 40, incremental: true })
  assert.equal(pages, 1) // page 2 never requested
  assert.equal(result.fetched, 0)
  assert.equal(result.items.length, 1)
  rmSync(dir, { recursive: true, force: true })
})

test('fetchLogItems: a corrupt cache degrades to a refetch (G6)', async () => {
  const dir = tmp('logcache-bad')
  const cacheFile = join(dir, 'log-items.json')
  writeFileSync(cacheFile, '{broken')
  const client = { async logPage() { return { page: 1, total: 1, items: [rawLog()] } } }
  const result = await fetchLogItems(client, { cacheFile, incremental: true })
  assert.equal(result.items.length, 1)
  rmSync(dir, { recursive: true, force: true })
})

// ── FX ──────────────────────────────────────────────────────────────────────

test('resolveRates: disk cache inside the TTL answers without the network', async () => {
  const dir = tmp('fx')
  const cacheFile = join(dir, 'fx.json')
  writeFileSync(cacheFile, JSON.stringify({ at: Date.now(), rates: { USD: 1, RUB: 90 } }))
  const result = await resolveRates({ currency: 'RUB', cacheFile })
  assert.equal(result.rates.RUB, 90)
  assert.equal(result.source, 'cache (1h)')
  rmSync(dir, { recursive: true, force: true })
})

test('resolveRates: a stale cache falls through to the network', async () => {
  const dir = tmp('fx-stale')
  const cacheFile = join(dir, 'fx.json')
  writeFileSync(cacheFile, JSON.stringify({ at: Date.now() - 7200_000, rates: { USD: 1, RUB: 90 } }))
  const fetchImpl = async () => ({ ok: true, json: async () => ({ rates: { RUB: 82 } }) })
  const result = await resolveRates({ currency: 'RUB', cacheFile, fetchImpl })
  assert.equal(result.rates.RUB, 82)
  assert.ok(existsSync(cacheFile))
  rmSync(dir, { recursive: true, force: true })
})
