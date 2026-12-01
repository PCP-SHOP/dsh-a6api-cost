/**
 * a6api reconciler — engine: actual spend with routing accounted for.
 *
 * The problem this module solves: every static price table guesses what a
 * model call cost. a6api (a new-api style aggregator) instead smart-routes
 * each request across supplier channels whose tariffs differ by ~10x, and it
 * shows the authoritative amount only in its own billing log (`quota`, in
 * 1/500000 USD units). This module joins DSH-side call records with a6api-side
 * billing rows and reports what was actually charged, per call, per day, per
 * channel.
 *
 * Framework-agnostic: the host entry (index.js) supplies capture, credentials
 * and home paths; everything here is pure computation over plain data, so it
 * is unit-testable without a harness.
 *
 * Ported from the standalone CLI (bin/reconcile.mjs) with these deliberate
 * differences:
 *   - records come from this plugin's own `llm/stream` capture, not from
 *     dsh-bill's records.jsonl;
 *   - credentials resolve through the harness credentials service with an
 *     environment fallback, so no plugin reads .credentials.yaml itself;
 *   - `seq` is never used as an identity key: it is a per-process counter and
 *     resets when the host restarts (a regression that once collapsed 106 of
 *     349 records into one). Identity is the line position in an append-only
 *     file, or a UUID for live capture.
 *
 * @module a6api-reconciler/engine
 */

/** new-api meters balance in integer quota: 1 USD = 500000 quota. */
export const QUOTA_PER_USD = 500000

// ── a6api log ───────────────────────────────────────────────────────────────

/** One raw log row, normalised to the fields the reconciler needs. */
export function normalizeLogItem(raw) {
  let other = {}
  try { other = JSON.parse(raw.other || '{}') } catch { /* keep defaults */ }
  const snapshot = other.channel_ratio_snapshot || {}
  const quota = Number(raw.quota || 0)
  return {
    id: raw.id,
    requestId: raw.request_id || `${raw.id}:${raw.created_at}`,
    at: Number(raw.created_at || 0),
    model: raw.model_name,
    prompt: Number(raw.prompt_tokens || 0),
    completion: Number(raw.completion_tokens || 0),
    cache: Number(other.cache_tokens || 0),
    quota,
    usd: quota / QUOTA_PER_USD,
    channel: raw.channel,
    channelName: raw.channel_name,
    listing: other.marketplace_listing_id ?? snapshot.listing_id ?? null,
    group: raw.group,
    tariff: {
      inputPerM: Number(other.marketplace_price_input_micros || 0) / 1e6,
      outputPerM: Number(other.marketplace_price_output_micros || 0) / 1e6,
      cacheReadPerM: Number(other.marketplace_price_cache_read_micros || 0) / 1e6,
    },
  }
}

/** Thin client for the a6api dashboard API. */
export function createA6apiClient({ baseURL, userId, token, fetchImpl = fetch, timeoutMs = 30000 }) {
  const root = String(baseURL || '').replace(/\/+$/, '')
  async function getJson(url) {
    const res = await fetchImpl(url, {
      headers: { Accept: 'application/json', 'New-Api-User': String(userId), Authorization: token },
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!res.ok) throw new Error(`a6api ${url}: HTTP ${res.status}`)
    const text = await res.text()
    const type = res.headers.get('content-type') || ''
    if (!type.includes('json')) {
      throw new Error(`a6api ${url}: expected JSON, got ${type || 'unknown'} (${text.slice(0, 60)})`)
    }
    return JSON.parse(text)
  }
  return {
    /** One page of the account billing log (page 1 = newest). */
    async logPage(page, pageSize = 100) {
      const json = await getJson(`${root}/api/log/self?p=${page}&page_size=${pageSize}`)
      const data = json?.data || {}
      return {
        page: Number(data.page ?? page),
        total: Number(data.total || 0),
        items: Array.isArray(data.items) ? data.items : [],
      }
    },
    /** Account totals (balance / used), useful for a cross-check. */
    async self() {
      const json = await getJson(`${root}/api/user/self`)
      const d = json?.data || {}
      return {
        quota: Number(d.quota || 0),
        usedQuota: Number(d.used_quota || 0),
        requestCount: Number(d.request_count || 0),
        balanceUsd: Number(d.quota || 0) / QUOTA_PER_USD,
        usedUsd: Number(d.used_quota || 0) / QUOTA_PER_USD,
        userId: d.id,
        username: d.username || d.display_name,
      }
    },
  }
}

/**
 * Walk the log newest→oldest, merging into a local cache file.
 *
 * `start_timestamp`/`end_timestamp` are ignored by this deployment (they
 * return `total: undefined` and zero rows), so paging is the only way in.
 * The cache makes repeat runs cheap: a page whose rows are all already known
 * ends the walk. `id` is not monotonic — `request_id` is the cache key.
 *
 * @returns {{items: object[], fetched: number, total: number, pages: number}}
 */
export async function fetchLogItems(client, { cacheFile, maxPages = 40, pageSize = 100, incremental = true, log } = {}) {
  const byKey = new Map()
  if (incremental && cacheFile) {
    try {
      if (readFileIfExists(cacheFile)) {
        for (const item of JSON.parse(readFileIfExists(cacheFile))) byKey.set(item.requestId, item)
      }
    } catch { /* a corrupt cache is only a cache */ }
  }

  let fetched = 0
  let total = 0
  let pages = 0
  for (let page = 1; page <= maxPages; page++) {
    const result = await client.logPage(page, pageSize)
    total = result.total
    pages = page
    if (result.items.length === 0) break
    let fresh = 0
    for (const raw of result.items) {
      const item = normalizeLogItem(raw)
      if (!byKey.has(item.requestId)) { byKey.set(item.requestId, item); fresh++ }
    }
    fetched += fresh
    // Newest-first: a page that adds nothing means we are past the cached range.
    if (incremental && fresh === 0 && page > 1) break
    if (page * pageSize >= total) break
  }

  const items = [...byKey.values()].sort((a, b) => b.at - a.at)
  if (cacheFile) {
    try { writeFileSyncSafe(cacheFile, JSON.stringify(items)) } catch (error) { log?.('cache write failed: ' + error?.message) }
  }
  return { items, fetched, total, pages }
}

function readFileIfExists(file) {
  try { return fsSync().readFileSync(file, 'utf8') } catch { return null }
}
function writeFileSyncSafe(file, data) {
  fsSync().mkdirSync(dirnameOf(file), { recursive: true })
  fsSync().writeFileSync(file, data)
}
function dirnameOf(file) {
  const i = Math.max(file.lastIndexOf('/'), file.lastIndexOf('\\'))
  return i > 0 ? file.slice(0, i) : '.'
}
import fs from 'node:fs'
function fsSync() { return fs }

// ── records ─────────────────────────────────────────────────────────────────

/**
 * Read persisted records (one JSON object per line). `seq` is deliberately
 * ignored as a key: a per-process counter. `recId` (assigned at capture) is
 * the identity when present.
 */
export function readRecords(file, { provider = null, sinceMs = 0 } = {}) {
  const text = readFileIfExists(file)
  if (!text) return []
  const out = []
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue
    let rec
    try { rec = JSON.parse(line) } catch { continue }
    if (!rec || typeof rec.time !== 'number') continue
    if (provider && rec.provider && rec.provider !== provider) continue
    if (rec.time < sinceMs) continue
    // Line position is stable for an append-only file: it is the identity.
    rec._line = out.length
    out.push(rec)
  }
  return out.sort((a, b) => a.time - b.time)
}

// ── matching ────────────────────────────────────────────────────────────────

/**
 * The join key: DSH reports disjoint buckets, a6api reports the prompt total.
 *
 *   a6api.prompt_tokens     === record.inputTokens + record.cacheReadTokens
 *   a6api.completion_tokens === record.outputTokens
 *   a6api.cache_tokens      === record.cacheReadTokens
 *
 * Verified against live account data before the matcher was written: the
 * triple identifies a call far more reliably than a timestamp, which is why a
 * generous time window is safe.
 */
export function signatureOfRecord(rec) {
  return {
    prompt: (rec.inputTokens || 0) + (rec.cacheReadTokens || 0),
    completion: rec.outputTokens || 0,
    cache: rec.cacheReadTokens || 0,
  }
}

/**
 * Join records to billing rows.
 *
 * Records are written when a call *starts*; a6api stamps the row when it
 * *settles*, so the window is one-sided with a little slack for clock skew.
 * Candidates are ranked by signature strength, then by time distance; a greedy
 * pass keeps the assignment one-to-one.
 *
 * @returns {{pairs: object[], pendingRecords: object[], unmatchedRecords: object[],
 *            unbilledRecords: object[], orphanLogs: object[]}}
 */
export function joinRecords(records, logs, { windowSec = 600, settleDelaySec = 90, nowMs = Date.now() } = {}) {
  const bySignature = new Map()
  for (const log of logs) {
    const key = `${log.prompt}:${log.completion}`
    if (!bySignature.has(key)) bySignature.set(key, [])
    bySignature.get(key).push(log)
  }

  const candidates = []
  for (const rec of records) {
    const sig = signatureOfRecord(rec)
    const list = bySignature.get(`${sig.prompt}:${sig.completion}`)
    if (!list) continue
    const startSec = rec.time / 1000
    for (const log of list) {
      const delta = log.at - startSec
      if (delta < -30 || delta > windowSec) continue
      candidates.push({ rec, log, delta, cacheMatch: log.cache === sig.cache })
    }
  }
  candidates.sort((a, b) => (Number(b.cacheMatch) - Number(a.cacheMatch)) || (a.delta - b.delta))

  const usedRecords = new Set()
  const usedLogs = new Set()
  const pairs = []
  for (const candidate of candidates) {
    if (usedRecords.has(candidate.rec) || usedLogs.has(candidate.log.requestId)) continue
    usedRecords.add(candidate.rec)
    usedLogs.add(candidate.log.requestId)
    pairs.push(candidate)
  }

  const orphanLogs = logs.filter((log) => !usedLogs.has(log.requestId))

  // Classify whatever is left. Three distinct meanings, and conflating them
  // makes a healthy ledger look broken:
  //   pending — younger than the settlement delay, a billing row cannot exist yet;
  //   unbilled — reported no tokens at all (aborted call / upstream error before
  //     usage), so a6api has nothing to charge: a legitimate outcome;
  //   missing  — real usage with no billing row: the only case worth investigating.
  const settlementMs = settleDelaySec * 1000
  const isUnbilled = (rec) =>
    (rec.inputTokens || 0) === 0 && (rec.outputTokens || 0) === 0 && (rec.cacheReadTokens || 0) === 0
  const pendingRecords = []
  const unbilledRecords = []
  const missingRecords = []
  for (const rec of records) {
    if (usedRecords.has(rec)) continue
    if (nowMs - rec.time < settlementMs) pendingRecords.push(rec)
    else if (isUnbilled(rec)) unbilledRecords.push(rec)
    else missingRecords.push(rec)
  }

  return { pairs, pendingRecords, unmatchedRecords: missingRecords, unbilledRecords, orphanLogs }
}

// ── FX ──────────────────────────────────────────────────────────────────────

/** USD→* table from the public source dsh-bill itself uses. Cached by the caller. */
export async function resolveRates({ currency = 'RUB', fetchImpl = fetch, cacheFile = null, nowMs = Date.now(), log } = {}) {
  // 1-hour disk cache keeps a page render from hitting the network.
  if (cacheFile) {
    try {
      const cached = JSON.parse(readFileIfExists(cacheFile) || 'null')
      if (cached && nowMs - cached.at < 3600_000 && cached.rates?.[currency] > 0) {
        return { rates: cached.rates, source: 'cache (1h)' }
      }
    } catch { /* a corrupt cache is only a cache */ }
  }
  const res = await fetchImpl('https://open.er-api.com/v6/latest/USD', { signal: AbortSignal.timeout(20000) })
  if (!res.ok) throw new Error(`FX source HTTP ${res.status}`)
  const json = await res.json()
  if (!json || typeof json.rates !== 'object') throw new Error('FX source returned no rates')
  const rates = { USD: 1, ...json.rates }
  if (cacheFile) {
    try { writeFileSyncSafe(cacheFile, JSON.stringify({ at: nowMs, rates })) } catch (error) { log?.('fx cache write failed: ' + error?.message) }
  }
  return { rates, source: 'open.er-api.com' }
}

// ── reporting ───────────────────────────────────────────────────────────────

const DAY_MS = 86400000

function dayKey(ms) {
  return new Date(ms).toISOString().slice(0, 10)
}

function percentile(arr, p) {
  return arr.length ? arr[Math.min(arr.length - 1, Math.floor(arr.length * p))] : null
}

/** Roll matched pairs up into the report the tool and the page print. */
export function summarize(pairs, {
  rates, currency = 'RUB', records, logs, pendingRecords, unmatchedRecords, unbilledRecords, orphanLogs,
} = {}) {
  const rate = Number(rates?.[currency] || 0)
  const toCur = (usd) => (Number.isFinite(rate) && rate > 0 ? usd * rate : null)

  let estUsd = 0
  let actualUsd = 0
  for (const { rec, log } of pairs) {
    estUsd += Number(rec.usd || 0)
    actualUsd += log.usd
  }

  const byDay = new Map()
  const byTariff = new Map()
  const byModel = new Map()
  for (const { rec, log, delta, cacheMatch } of pairs) {
    const day = dayKey(log.at * 1000)
    const est = Number(rec.usd || 0)
    const bucket = byDay.get(day) || { day, calls: 0, estUsd: 0, actualUsd: 0, tokens: { prompt: 0, completion: 0, cache: 0 } }
    bucket.calls++
    bucket.estUsd += est
    bucket.actualUsd += log.usd
    bucket.tokens.prompt += log.prompt
    bucket.tokens.completion += log.completion
    bucket.tokens.cache += log.cache
    byDay.set(day, bucket)

    const tariffKey = `${log.tariff.inputPerM}/${log.tariff.outputPerM}/${log.tariff.cacheReadPerM}`
    const t = byTariff.get(tariffKey) || { tariff: log.tariff, tariffKey, calls: 0, actualUsd: 0, channel: log.channel, listing: log.listing }
    t.calls++
    t.actualUsd += log.usd
    if (!t.channel && log.channel) t.channel = log.channel
    if (t.listing == null && log.listing != null) t.listing = log.listing
    byTariff.set(tariffKey, t)

    const m = byModel.get(log.model) || { model: log.model, calls: 0, estUsd: 0, actualUsd: 0 }
    m.calls++
    m.estUsd += est
    m.actualUsd += log.usd
    byModel.set(log.model, m)
  }

  const deltas = pairs.map((p) => p.delta).sort((a, b) => a - b)

  return {
    currency,
    fxRate: rate || null,
    fxSource: rates?.__source ?? null,
    matched: pairs.length,
    records: records.length,
    logs: logs.length,
    pending: pendingRecords.length,
    unbilled: unbilledRecords.length,
    unmatchedRecords: unmatchedRecords.length,
    orphanLogs: orphanLogs.length,
    estUsd,
    actualUsd,
    estCurrency: toCur(estUsd),
    actualCurrency: toCur(actualUsd),
    factor: actualUsd > 0 ? estUsd / actualUsd : null,
    deltaUsd: estUsd - actualUsd,
    deltaCurrency: toCur(estUsd - actualUsd),
    cacheSignatureMatches: pairs.filter((p) => p.cacheMatch).length,
    joinDeltaSec: {
      min: deltas[0] ?? null,
      p50: percentile(deltas, 0.5),
      p90: percentile(deltas, 0.9),
      max: deltas[deltas.length - 1] ?? null,
    },
    firstCallAt: pairs.length ? Math.min(...pairs.map((p) => p.rec.time)) : null,
    lastCallAt: pairs.length ? Math.max(...pairs.map((p) => p.rec.time)) : null,
    byDay: [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day)),
    byTariff: [...byTariff.values()].sort((a, b) => b.actualUsd - a.actualUsd),
    byModel: [...byModel.values()].sort((a, b) => b.actualUsd - a.actualUsd),
    unmatchedRecordList: unmatchedRecords.slice(-20).map((rec) => ({
      time: rec.time, model: rec.model, provider: rec.provider,
      inputTokens: rec.inputTokens, outputTokens: rec.outputTokens, cacheReadTokens: rec.cacheReadTokens,
    })),
    orphanLogList: orphanLogs.slice(0, 20).map((l) => ({ at: l.at, model: l.model, usd: l.usd, channel: l.channel })),
    pairs: pairs.map(({ rec, log, delta, cacheMatch }) => ({
      recId: rec.recId,
      time: rec.time,
      sessionId: rec.sessionId,
      model: log.model,
      prompt: log.prompt,
      completion: log.completion,
      cache: log.cache,
      estUsd: Number(rec.usd || 0),
      estCurrency: toCur(Number(rec.usd || 0)),
      actualUsd: log.usd,
      actualCurrency: toCur(log.usd),
      channel: log.channel,
      listing: log.listing,
      tariff: log.tariff,
      quota: log.quota,
      joinDeltaSec: delta,
      cacheMatch,
    })),
  }
}

export { DAY_MS }
