// START_MODULE_CONTRACT
// id: dsh-a6api-cost/index.js
// version: 1.0.0
// status: stable
//
// PURPOSE
//   Actual spend accounting for the a6api marketplace, designed to REPLACE
//   dsh-bill on a deployment whose provider routes through a6api (a new-api
//   style aggregator that smart-routes each request across supplier channels
//   whose tariffs differ ~10x). No static per-model price table can reproduce
//   what such an account is charged; the authoritative amount is the `quota`
//   field of a6api's own billing log. The plugin therefore does both halves:
//   captures every model call itself through the `llm/stream` waterfall (the
//   same surface dsh-bill uses, minus the pricing), then joins the captured
//   calls to the a6api billing log by the token triple and reports what was
//   actually charged — per call, per day, per routed channel — plus the
//   estimate/actual gap.
//
// SCOPE
//   The `llm/stream` capture (records with token counts, no pricing), the
//   append-only records file under `<dshHome>/dsh-a6api-cost/`, the
//   incremental a6api log cache, the join, the summary, the FX cache, the
//   `a6_spend` agent tool, and `POST /dsh-a6api-cost/api` with actions
//   `spend`, `reconcile`, `records`, `session-cost`, `periods`, `reset`,
//   `ping`, `auth-status` (also returns the plugin version for display),
//   `credentials-set`, `credential-clear`.
//
// GUARANTEES
//   G1  Capture never blocks or breaks generation: a throw inside the observe
//       wrapper cannot stop chunks from flowing, and a capture failure is
//       swallowed (recording is best-effort, streaming is the product).
//   G2  No record stores prompt text: token counts, model, provider, purpose,
//       session id, timestamps only.
//   G3  No credential value ever reaches a record, a response body, or a log
//       line — only the ref name and whether it resolved.
//   G4  Every reconciliation failure (missing credentials, a6api unreachable,
//       bad JSON) becomes `{ ok: false, error }` on whichever surface asked;
//       the other surfaces keep working. The last error is remembered and
//       reported by `ping`.
//   G5  The join is one-to-one and deterministic; `seq` is never used as an
//       identity key (per-process counter, resets on host restart).
//   G6  The log walk is bounded (maxPages) and incremental (stops at the first
//       fully-cached page); a corrupt cache degrades to a refetch, never to a
//       throw.
//   G7  Reconciliations are serialized through one promise chain; a refresh
//       asked while one runs joins the in-flight result.
//   G8  Provider is captured metadata, never a scope: the money comes from
//       the a6api billing log, and DSH may stamp a different provider id on
//       calls after a mid-chat model switch (2026-12-01 gpt-6-astra case).
//       Every reader folds over all records; the optional `provider` config
//       narrows it, and its default is every provider.
//
// MUST NOT
//   N1  Price anything from a static table: the whole point of the plugin is
//       that a6api's routing makes table pricing wrong by an order of
//       magnitude. The `estUsd` field carried on records (optionally, from the
//       dsh-a6api rate card) is an estimate and is labelled as one.
//   N2  Register any route outside `/dsh-a6api-cost/`.
//   N3  Write to any file outside `<dshHome>/dsh-a6api-cost/` and the
//       temp-directory fallback.
//   N4  Block the llm/stream waterfall on any network call: reconciliation
//       happens on demand, never inline with generation.
//
// HARNESS SURFACES
//   export name = 'dsh-a6api-cost'
//   export apply(ctx, config) — reads the row config from cordis.patch.yml
//   ctx.on('llm/stream', ...) waterfall wrap
//   ctx.inject(['tools'|'webServer'|'credentials'], child => ...)
//   defineTool from '@deepseek-ai/dsh-tools' (optional host import, guarded)
//
// VERIFY
//   node test/engine.test.mjs — join, signature, classification, FX, quota math.
//   node test/host.test.mjs   — capture shape, records-file round trip, config
//                               coercion, action dispatch of the API handler.
// END_MODULE_CONTRACT

import { join } from 'node:path'
import { homedir } from 'node:os'
import { appendFileSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import {
  QUOTA_PER_USD, createA6apiClient, fetchLogItems, joinRecords,
  readRecords, resolveRates, summarize,
} from './lib/engine.js'

/** Resolve the plugin's own state directory (falls back to temp, G3/N3). */
export function stateDirOf(config) {
  const home = config?.dshHome || process.env.DSH_HOME || join(homedir(), '.dsh')
  const preferred = join(home, 'dsh-a6api-cost')
  try {
    mkdirSync(preferred, { recursive: true })
    return { dir: preferred, fallback: false }
  } catch (error) {
    if (error.code !== 'EPERM' && error.code !== 'EACCES') throw error
    const fallback = join(homedir(), '.dsh-a6api-cost')
    mkdirSync(fallback, { recursive: true })
    return { dir: fallback, fallback: true }
  }
}

/** Coerce the row config to the declared shape; unknown/invalid → defaults. */
export function coerceConfig(raw = {}) {
  const num = (v, d, lo, hi) => {
    const n = Number(v)
    return Number.isFinite(n) && n >= lo && n <= hi ? n : d
  }
  return {
    baseUrl: typeof raw.baseUrl === 'string' && raw.baseUrl ? raw.baseUrl : 'https://api.a6api.vip',
    accessTokenRef: typeof raw.accessTokenRef === 'string' && raw.accessTokenRef ? raw.accessTokenRef : 'A6API_ACCESS_TOKEN',
    userIdRef: typeof raw.userIdRef === 'string' && raw.userIdRef ? raw.userIdRef : 'A6API_USER_ID',
    // '' (every provider) by default: DSH may stamp a different provider id
    // on calls after a mid-chat model switch while the money still lands in
    // the same a6api account — a hard filter would silently drop them.
    provider: typeof raw.provider === 'string' ? raw.provider : '',
    currency: typeof raw.currency === 'string' && raw.currency ? raw.currency : 'RUB',
    matchWindowSec: num(raw.matchWindowSec, 600, 30, 86400),
    settleDelaySec: num(raw.settleDelaySec, 90, 0, 3600),
    maxPages: num(raw.maxPages, 40, 1, 500),
    pageSize: num(raw.pageSize, 100, 10, 500),
    maxRecords: num(raw.maxRecords, 20000, 100, 1e6),
    dshHome: typeof raw.dshHome === 'string' && raw.dshHome ? raw.dshHome : undefined,
  }
}

/** Plugin version for display, read once from the adjacent package.json.
 *  Null when unreadable — the panel hides the badge instead of lying. */
let cachedVersion
export function pluginVersion() {
  if (cachedVersion !== undefined) return cachedVersion
  try {
    const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'))
    cachedVersion = typeof pkg.version === 'string' ? pkg.version : null
  } catch {
    cachedVersion = null
  }
  return cachedVersion
}

/** Read the records file back (test/debug helper; the join re-reads it). */
export function recordsPathOf(state) {
  return join(state.dir, 'records.jsonl')
}

export default {
  name: 'dsh-a6api-cost',
  inject: [],
  apply(ctx, config = null) {
    const cfg = coerceConfig(config)
    const state = stateDirOf(cfg)
    const recordsFile = join(state.dir, 'records.jsonl')
    const logCacheFile = join(state.dir, 'log-items.json')
    const fxCacheFile = join(state.dir, 'fx.json')
    const log = (message) => console.warn(`dsh-a6api-cost: ${message}`)

    // ── capture: wrap the llm/stream waterfall, observe usage, pass chunks ──
    //
    // Records carry no pricing (N1): a6api decides the money, this file only
    // carries the token identity the join needs. G1: generation never waits
    // for us; a failure to append is swallowed.
    //
    // Subagent attribution: a subagent session created in this process fires
    // `session/created` with its header (`origin: 'subagent'`,
    // `parentSession`). The map child → parent lets a call made by a subagent
    // be attributed to the chat that spawned it, both live (via the map) and
    // on disk (`parentSessionId` in the record, so attribution survives a
    // restart). Sessions created before this version loaded are unknown —
    // their spend stays in the totals but not in a specific chat's figure.
    const childToParent = new Map()
    ctx.on('session/created', (session) => {
      const header = session?.header
      if (header?.origin === 'subagent' && typeof header.parentSession === 'string') {
        childToParent.set(session.id, header.parentSession)
      }
    }, { global: true })

    let recordSeq = 0
    ctx.on('llm/stream', (options, next) => {
      const source = next()
      const startedAt = Date.now()
      let usage = null
      async function* observe() {
        try {
          for await (const chunk of source) {
            if (chunk && chunk.type === 'usage' && chunk.usage) usage = chunk.usage
            yield chunk
          }
        } finally {
          try {
            if (usage) {
              const sessionId = typeof options?.sessionId === 'string' ? options.sessionId : undefined
              const rec = {
                recId: `${startedAt}:${recordSeq++}`,
                time: startedAt,
                sessionId,
                parentSessionId: sessionId ? childToParent.get(sessionId) : undefined,
                provider: options?.provider ?? 'unknown',
                model: options?.model ?? 'unknown',
                purpose: options?.purpose ?? 'agent',
                inputTokens: usage.inputTokens ?? 0,
                outputTokens: usage.outputTokens ?? 0,
                cacheReadTokens: usage.cacheReadTokens ?? 0,
                cacheWriteTokens: usage.cacheWriteTokens ?? 0,
              }
              appendFileSync(recordsFile, JSON.stringify(rec) + '\n')
            }
          } catch { /* G1: capture is best-effort */ }
        }
      }
      return observe()
    })

    // ── credentials ──────────────────────────────────────────────────────────
    // The dashboard API needs Authorization AND New-Api-User. The user id is
    // not always a configured ref: dsh-a6api derives it from the access
    // token's own JWT claim (`id` / `user_id` / `userId` / `uid`), which
    // avoids a second credential for the same account. Same derivation here.
    function decodeTokenUserId(token) {
      if (typeof token !== 'string') return null
      const parts = token.split('.')
      if (parts.length !== 3) return null
      try {
        const json = Buffer.from(parts[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')
        const payload = JSON.parse(json)
        for (const key of ['id', 'user_id', 'userId', 'uid']) {
          const id = Number(payload?.[key])
          if (Number.isFinite(id) && id > 0) return Math.round(id)
        }
        return null
      } catch {
        return null
      }
    }

    async function resolveAuth() {
      let token, userId
      // credentials.resolve resolves to `undefined` (not a throw) when a ref
      // is not configured, and to `{ value, source }` when it is.
      const take = (result) => (result && typeof result === 'object' && 'value' in result ? result.value : result)
      try {
        await ctx.inject(['credentials'], async (child) => {
          try { token = take(await child.credentials.resolve(cfg.accessTokenRef)) } catch { /* env fallback below */ }
          try { userId = take(await child.credentials.resolve(cfg.userIdRef)) } catch { /* token claim below */ }
        })
      } catch { /* credentials service unavailable: env fallback */ }
      if (!token) token = process.env[cfg.accessTokenRef]
      if (!userId) userId = process.env[cfg.userIdRef]
      const via = { token: token ? `ref ${cfg.accessTokenRef}` : null, userId: null }
      if (!userId && token) {
        const claimed = decodeTokenUserId(token)
        if (claimed) { userId = String(claimed); via.userId = 'access token claim' }
      } else if (userId) {
        via.userId = `ref ${cfg.userIdRef}`
      }
      const ok = Boolean(token && userId)
      return { ok, token, userId, via, error: ok ? null : `credentials not resolved: ${cfg.accessTokenRef} / ${cfg.userIdRef}` }
    }

    // ── reconciliation, serialized (G7) ─────────────────────────────────────
    let chain = Promise.resolve()
    let lastError = null
    let lastRunAt = null
    let inFlight = null

    async function reconcile(options = {}) {
      const run = async () => {
        const auth = await resolveAuth()
        if (!auth.ok) {
          lastError = auth.error
          return { ok: false, error: auth.error, auth }
        }
        const client = createA6apiClient({ baseURL: cfg.baseUrl, userId: auth.userId, token: auth.token })
        let rates
        try {
          rates = await resolveRates({ currency: cfg.currency, cacheFile: fxCacheFile, log })
        } catch (error) {
          lastError = `FX: ${error?.message ?? error}`
          return { ok: false, error: lastError }
        }
        rates.rates = { ...rates.rates, __source: rates.source }
        let logResult
        try {
          logResult = await fetchLogItems(client, {
            cacheFile: logCacheFile, maxPages: cfg.maxPages, pageSize: cfg.pageSize,
            incremental: options.incremental !== false, log,
          })
        } catch (error) {
          lastError = `a6api log: ${error?.message ?? error}`
          return { ok: false, error: lastError }
        }
        const sinceMs = options.sinceMs ?? 0
        const records = readRecords(recordsFile, { provider: cfg.provider || null, sinceMs })
        const joined = joinRecords(records, logResult.items, {
          windowSec: cfg.matchWindowSec, settleDelaySec: cfg.settleDelaySec,
        })
        const summary = summarize(joined.pairs, {
          rates: rates.rates, currency: cfg.currency, records,
          logs: logResult.items,
          pendingRecords: joined.pendingRecords,
          unmatchedRecords: joined.unmatchedRecords,
          unbilledRecords: joined.unbilledRecords,
          orphanLogs: joined.orphanLogs,
        })
        lastError = null
        lastRunAt = Date.now()
        const persisted = { ...summary, generatedAt: lastRunAt, logFetched: logResult.fetched, logPages: logResult.pages }
        try {
          const slim = {
            currency: persisted.currency, fxRate: persisted.fxRate, matched: persisted.matched,
            records: persisted.records, logs: persisted.logs, pending: persisted.pending,
            unbilled: persisted.unbilled, unmatchedRecords: persisted.unmatchedRecords,
            orphanLogs: persisted.orphanLogs, estUsd: persisted.estUsd, actualUsd: persisted.actualUsd,
            estCurrency: persisted.estCurrency, actualCurrency: persisted.actualCurrency,
            factor: persisted.factor, generatedAt: persisted.generatedAt,
          }
          writeFileSync(join(state.dir, 'summary.json'), JSON.stringify(slim, null, 2))
        } catch { /* summary persistence is best-effort */ }
        return { ok: true, summary: persisted }
      }
      if (inFlight) return inFlight
      inFlight = chain.then(run, run).finally(() => { inFlight = null })
      chain = inFlight.then(() => {}, () => {})
      return inFlight
    }

    // ── local folds for the UI surfaces ─────────────────────────────────────
    // Both answer from the records file and the log cache on disk — no network,
    // no credentials needed. A session/period figure is therefore always the
    // last reconciled view of reality, refreshed whenever a reconcile runs.
    function cachedRates() {
      try {
        const cached = JSON.parse(readFileSync(fxCacheFile, 'utf8') || 'null')
        if (cached && cached.rates && typeof cached.rates === 'object') return cached.rates
      } catch { /* a corrupt cache is only a cache */ }
      return null
    }

    function cachedLogItems() {
      try {
        const items = JSON.parse(readFileSync(logCacheFile, 'utf8') || 'null')
        if (Array.isArray(items)) return items
      } catch { /* a corrupt cache is only a cache */ }
      return []
    }

    function localFold({ sessionId = null, subOnly = false, sinceMs = 0 } = {}) {
      const records = readRecords(recordsFile, { provider: cfg.provider || null, sinceMs })
      // Scope by chat: the chat's own calls, plus the calls its subagents
      // made — attributed live through the child→parent map (this process)
      // and durably through each record's parentSessionId (survives restarts).
      // `subOnly` keeps just the subagent share, so the UI can show it apart.
      const scoped = sessionId
        ? records.filter((rec) => {
            const parent = rec.parentSessionId ?? childToParent.get(rec.sessionId)
            if (subOnly) return parent === sessionId && rec.sessionId !== sessionId
            return rec.sessionId === sessionId || parent === sessionId
          })
        : records
      const joined = joinRecords(scoped, cachedLogItems(), {
        windowSec: cfg.matchWindowSec, settleDelaySec: cfg.settleDelaySec,
      })
      const rate = cfg.currency ? Number(cachedRates()?.[cfg.currency] || 0) : 0
      let usd = 0
      let calls = 0
      const byModel = new Map()
      for (const { rec, log } of joined.pairs) {
        usd += log.usd
        calls++
        const m = byModel.get(log.model) || { model: log.model, calls: 0, usd: 0 }
        m.calls++
        m.usd += log.usd
        byModel.set(log.model, m)
      }
      return {
        matched: calls,
        records: scoped.length,
        // Earliest captured call (ms): readRecords sorts by time, so the
        // first element is when this machine's statistics begin.
        firstAt: scoped.length ? scoped[0].time : null,
        usd,
        amount: rate > 0 ? usd * rate : null,
        currency: rate > 0 ? cfg.currency : null,
        byModel: [...byModel.values()].sort((a, b) => b.usd - a.usd).slice(0, 5),
      }
    }

    // ── credentials management (settings UI) ────────────────────────────────
    // The settings panel writes the two refs straight into the host's
    // credentials store (`credentials.set` → .credentials.yaml, file source).
    // No secret value is ever echoed back: status reports configured/source
    // flags plus a masked preview (first 5 + last 4 characters, like the
    // dsh-a6api panel does), and new values travel one way, browser → host.
    function maskValue(value) {
      if (typeof value !== 'string' || value.length < 10) return '•••••'
      return value.slice(0, 5) + '*'.repeat(Math.min(14, value.length - 9)) + value.slice(-4)
    }
    async function describeAuth() {
      const status = { token: { configured: false, source: null, preview: null }, userId: { configured: false, source: null, preview: null } }
      try {
        await ctx.inject(['credentials'], async (child) => {
          try {
            status.token = await child.credentials.describe(cfg.accessTokenRef)
            const resolved = await child.credentials.resolve(cfg.accessTokenRef)
            status.token.preview = maskValue(typeof resolved === 'object' && resolved !== null ? resolved.value : resolved)
          } catch { /* not configured */ }
          try {
            status.userId = await child.credentials.describe(cfg.userIdRef)
            // The user id is masked uniformly — it identifies the account and
            // is not a secret, but the panel reads cleaner without it.
            status.userId.preview = '•••••'
          } catch { /* not configured */ }
        })
      } catch { /* credentials service unavailable */ }
      if (!status.token.configured) status.token.configured = Boolean(process.env[cfg.accessTokenRef])
      if (!status.userId.configured) status.userId.configured = Boolean(process.env[cfg.userIdRef])
      if (!status.token.configured) status.token.preview = null
      if (!status.userId.configured) status.userId.preview = null
      return status
    }

    // ── auto-reconcile ───────────────────────────────────────────────────────
    // UI figures are folds over the log cache; without a periodic walk they
    // would sit at zero until someone asked the agent tool. The UI poll is
    // the natural driver: while credentials are configured, a UI surface
    // kicked a walk more than 2 minutes ago, or none ever ran, the next
    // figures request starts one in the background (serialized by the same
    // chain, G7). The response answers from the cache as it is; the next
    // poll carries the fresh figure.
    let lastKick = 0
    function maybeAutoReconcile() {
      const now = Date.now()
      const stale = lastRunAt === null || now - lastRunAt > 120000
      if (inFlight || !stale || now - lastKick < 30000) return
      lastKick = now
      reconcile({ incremental: true }).catch(() => { /* lastError already recorded */ })
    }

    // ── API handler (shared by the HTTP carrier and any other surface) ──────
    async function handleAction(body = {}) {
      const base = { ok: true, plugin: 'dsh-a6api-cost', stateDir: state.dir, stateFallback: state.fallback }
      switch (body?.action) {
        case 'ping':
          return { ...base, records: existsSync(recordsFile), lastError, lastRunAt, quotaPerUsd: QUOTA_PER_USD }
        case 'spend': {
          const sinceMs = typeof body.days === 'number' && body.days > 0 ? Date.now() - body.days * 86400000 : 0
          const result = await reconcile({ sinceMs, incremental: body.refresh ? false : true })
          return { ...base, ...result }
        }
        case 'reconcile':
          return { ...base, ...(await reconcile({ incremental: false })) }
        case 'records': {
          const sinceMs = typeof body.days === 'number' && body.days > 0 ? Date.now() - body.days * 86400000 : 0
          const records = readRecords(recordsFile, { provider: cfg.provider || null, sinceMs })
          return { ...base, count: records.length, records: records.slice(-500) }
        }
        // UI surfaces (client.js). Read-only folds over the local caches.
        // Figures need credentials only to REFRESH (the a6api log fetch);
        // without a configured pair they are deliberately shown as dashes so
        // a stale local fold never reads as a live fact.
        case 'session-cost': {
          const auth = await resolveAuth()
          if (!auth.ok) return { ...base, authOk: false }
          maybeAutoReconcile()
          const sessionId = typeof body.sessionId === 'string' ? body.sessionId : null
          if (!sessionId) return { ...base, authOk: auth.ok, error: 'sessionId required' }
          const fold = localFold({ sessionId })
          // The subagent share of this chat, so the pill can show the
          // chat's own figure plus the work it delegated, separately.
          const sub = localFold({ sessionId, subOnly: true })
          return {
            ...base, authOk: true, ...fold,
            sub: { usd: sub.usd, amount: sub.amount, matched: sub.matched },
          }
        }
        case 'periods': {
          const auth = await resolveAuth()
          if (!auth.ok) return { ...base, authOk: false }
          maybeAutoReconcile()
          const all = localFold({})
          const dayStart = new Date(); dayStart.setHours(0, 0, 0, 0)
          const monthStart = new Date(); monthStart.setDate(1); monthStart.setHours(0, 0, 0, 0)
          const day = localFold({ sinceMs: dayStart.getTime() })
          const month = localFold({ sinceMs: monthStart.getTime() })
          return {
            ...base,
            authOk: true,
            currency: all.currency,
            periods: { day: day.usd, month: month.usd, all: all.usd },
            amounts: {
              day: day.amount, month: month.amount, all: all.amount,
            },
            calls: { day: day.matched, month: month.matched, all: all.matched },
            // When this machine's statistics begin, ms epoch (null = no records).
            since: all.firstAt,
          }
        }
        // Settings panel: credential status (flags only, never values) and
        // the write path for the two refs.
        case 'auth-status':
          return { ...base, auth: await describeAuth(), version: pluginVersion(), lastError, lastRunAt }
        case 'credentials-set': {
          const token = typeof body.token === 'string' ? body.token.trim() : null
          const userId = body.userId == null ? null : String(body.userId).trim()
          if (!token && !userId) return { ...base, ok: false, error: 'nothing to store' }
          if (token !== null && !/^[A-Za-z0-9._:/+=-]{16,256}$/.test(token)) {
            return { ...base, ok: false, error: 'token does not look like an access token (16-256 chars, no spaces)' }
          }
          if (userId !== null && userId !== '' && !/^\d{1,12}$/.test(userId)) {
            return { ...base, ok: false, error: 'user id must be a number' }
          }
          try {
            await ctx.inject(['credentials'], async (child) => {
              if (token) await child.credentials.set(cfg.accessTokenRef, token)
              if (userId) await child.credentials.set(cfg.userIdRef, userId)
            })
          } catch (error) {
            return { ...base, ok: false, error: `credentials store: ${error?.message ?? error}` }
          }
          // Validate immediately: a full reconcile with the new pair answers
          // whether the dashboard API accepts them. The result decides what
          // the figures show — no restart needed, refs resolve live.
          const verification = await reconcile({ incremental: false })
          return {
            ...base,
            auth: await describeAuth(),
            verified: verification.ok === true,
            verification: verification.ok === true
              ? { matched: verification.summary?.matched, actualCurrency: verification.summary?.actualCurrency }
              : { error: verification.error },
            lastError,
            lastRunAt,
          }
        }
        // Clear one stored ref: `credentials.set(ref, undefined)` deletes it
        // from the store. `field` names which one; anything else is refused.
        case 'credential-clear': {
          const field = body.field
          const ref = field === 'token' ? cfg.accessTokenRef : field === 'userId' ? cfg.userIdRef : null
          if (!ref) return { ...base, ok: false, error: 'field must be "token" or "userId"' }
          try {
            await ctx.inject(['credentials'], async (child) => {
              await child.credentials.set(ref, undefined)
            })
          } catch (error) {
            return { ...base, ok: false, error: `credentials store: ${error?.message ?? error}` }
          }
          lastError = null
          return { ...base, auth: await describeAuth(), lastError, lastRunAt }
        }
        // Statistics reset: destructive, so it needs `confirm: true`. Deletes
        // the captured records and the billing-log cache; the FX cache is
        // deliberately kept (a rate table is not statistics). The a6api
        // account itself is never touched.
        case 'reset': {
          if (body.confirm !== true) {
            return { ...base, ok: false, needConfirm: true, error: 'reset requires confirm: true' }
          }
          const removed = []
          for (const file of [recordsFile, logCacheFile, join(state.dir, 'summary.json')]) {
            try { if (existsSync(file)) { unlinkSync(file); removed.push(file) } } catch (error) {
              return { ...base, ok: false, error: `cannot remove ${file}: ${error?.message ?? error}` }
            }
          }
          lastError = null
          lastRunAt = null
          return { ...base, removed: removed.length }
        }
        default:
          return { ok: false, error: 'unknown action' }
      }
    }

    // ── agent tool ───────────────────────────────────────────────────────────
    ctx.inject(['tools'], (child) => {
      // defineTool lives in a host-profile package; a guarded optional import
      // keeps a load failure from becoming a harness-wide fatal (the pattern
      // dsh-bill established for exactly this reason).
      import('@deepseek-ai/dsh-tools').then((mod) => {
        if (!mod?.defineTool) return
        try {
          child.effect(() => child.tools.register(mod.defineTool({
            name: 'a6_spend',
            description: 'Actual LLM spend on this machine as charged by the a6api '
              + 'marketplace (its own billing log), joined to captured calls by token '
              + 'identity. Reports real totals per day/model/routed channel and the gap '
              + 'against a static-price estimate. Optionally scope to a number of days back.',
            parameters: {
              days: { type: 'number', description: 'How many days back from now to include. Default 7; 0 means all captured history.' },
              refresh: { type: 'boolean', description: 'Refetch the whole a6api billing log instead of the incremental walk. Default false.' },
            },
            output: {
              schema: {
                type: 'object',
                properties: {
                  summary: { type: 'string' },
                  actualUsd: { type: 'number' },
                  estUsd: { type: 'number' },
                  matched: { type: 'number' },
                },
                additionalProperties: true,
              },
              render: (args, value) => [{ type: 'text', text: value?.summary ?? JSON.stringify(value) }],
            },
            execute: async (args) => {
              const days = Number.isFinite(Number(args?.days)) ? Number(args.days) : 7
              const result = await reconcile({ sinceMs: days > 0 ? Date.now() - days * 86400000 : 0 })
              if (!result.ok) return { summary: `reconciliation failed: ${result.error}`, error: result.error }
              const s = result.summary
              const cur = (v) => (v == null ? '—' : `${v.toFixed(2)} ${s.currency}`)
              const windowText = days > 0 ? `over the last ${days === 1 ? '24 hours' : `${days} days`}` : 'all captured history'
              const top = s.byTariff.slice(0, 3).map((t) =>
                `ch${t.channel ?? '?'} ${t.calls} calls ${cur(t.actualUsd * (s.fxRate || 0))}`).join(', ')
              const summary = [
                `a6api actually charged ${cur(s.actualCurrency)} ($${s.actualUsd.toFixed(6)}) ${windowText}, ${s.matched} matched calls.`,
                `A static price table would have claimed ${cur(s.estCurrency)} ($${s.estUsd?.toFixed?.(6) ?? s.estUsd}) — ${s.factor == null ? 'n/a' : `×${s.factor.toFixed(2)}`}.`,
                s.unmatchedRecords ? `${s.unmatchedRecords} calls with real tokens have NO billing row — worth investigating.` : '',
                s.unbilled ? `${s.unbilled} calls were never billed (0 tokens, aborted — normal).` : '',
                s.orphanLogs ? `${s.orphanLogs} billing rows belong to other clients/retries (outside DSH).` : '',
                top ? `Top routed channels: ${top}.` : '',
              ].filter(Boolean).join(' ')
              return { summary, actualUsd: s.actualUsd, estUsd: s.estUsd, matched: s.matched, detail: s }
            },
          })), 'dsh-a6api-cost: a6_spend tool')
        } catch (error) {
          log('a6_spend not registered — ' + (error?.message ?? error))
        }
      }).catch(() => { /* a profile without @deepseek-ai/dsh-tools keeps the HTTP surface */ })
    })

    // ── HTTP carrier ─────────────────────────────────────────────────────────
    ctx.inject(['webServer'], (child) => {
      child.effect(() => child.webServer.register({
        kind: 'exact',
        path: '/dsh-a6api-cost/api',
        handler: async (req, res) => {
          const sendJson = (obj) => {
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
            res.end(JSON.stringify(obj))
          }
          let body = {}
          try {
            let data = ''
            for await (const chunk of req) {
              data += chunk
              if (data.length > 1e6) { req.destroy(); throw new Error('body too large') }
            }
            if (data.trim()) body = JSON.parse(data)
          } catch (error) {
            return sendJson({ ok: false, error: error?.message ?? String(error) })
          }
          try {
            sendJson(await handleAction(body))
          } catch (error) {
            sendJson({ ok: false, error: error?.message ?? String(error) })
          }
        },
      }), 'dsh-a6api-cost: http api')
    })
  },
}
