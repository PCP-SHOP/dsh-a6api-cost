# dsh-a6api-cost — changelog

## 1.2.5

- Left sidebar: instead of the generic "Month" label, the current month's name
  is shown — "За декабрь:" in Russian, "In December:" in English; "All time"
  was replaced with "Total" ("Всего:" in Russian). The monthly total is still
  calculated from the 1st of the current month, 00:00 host local time,
  including calls started exactly at that moment.
- The plugin settings panel (token, User ID, statistics, reset) moved from a
  separate tab in Settings → Plugins to the `dsh-a6api-cost` bundle page in the
  plugin manager (the `plugins.bundle.config` slot) — the same place where
  official bundles keep their settings.

## 1.2.4

- The chat cost pill moved from the composer tool row to the statistics line
  below the chat card (`conversation.composer.dock`), pinned to the right edge:
  the chat total and the subagent share in parentheses sit next to the context
  indicator without overlapping it. The previous location — inside the
  "+ / workspace recording" row — could only fit the pill over neighbouring
  elements (the row has no line wrapping).

## 1.2.3

- Sidebar: a "Month" row was added between "Today" and "All time" — the total
  from the 1st of the current month (the `month` field in `periods` was
  already calculated but not shown).
- After the all-time total, the date when statistics began is shown in
  parentheses (DD-MM-YYYY) — the time of the earliest recorded call on this
  machine (new `since` field in the `periods` response).

## 1.2.2

- Fix: after switching models mid-chat, new calls stopped being counted in the
  chat cost pill. Cause: DSH marks calls to the new model with a different
  provider (e.g. `gpt` instead of `a6api`), while the plugin filtered records
  by the `a6api` provider before folding — records were dropped entirely even
  though the charges still went to the same a6api account and appeared in the
  billing log. The provider filter is now disabled by default (empty string =
  all providers), including in the profile config; an explicit value still
  narrows the selection if needed.

## 1.2.1

- The plugin settings panel (DSH Settings → Plugins → a6api Cost) now shows the
  installed plugin version: on a separate line above the credentials. The
  value comes from the host side (`auth-status` returns the `version` field
  from `package.json`).
- Fixed the release archive contents: `dsh-a6api-cost-1.2.0.zip` was missing
  `client.js` (the browser half of the plugin declared in `package.json` via
  the `dsh.client` section and the `./client` export), so installing from that
  archive failed. The 1.2.0 archive was rebuilt with the complete file set; the
  1.2.1 archive was built with it from the start.

## 1.2.0

- Subagent spend is now attributed to the chat that spawned it. The cost pill
  under the chat shows the chat's own total plus, in parentheses and smaller
  font, the amount spent by its subagents (the tooltip shows the number of
  their reconciled calls). Attribution is live via the "subagent → parent" map
  built from `session/created` event headers (`origin: 'subagent'`,
  `parentSession`) and is persisted as `parentSessionId` in each record, so it
  survives a restart. The "Today / All time" block already included subagents
  and is unchanged.
- Settings panel: "Save" / "Clear" buttons for each section (a 1.1.0 line,
  repeated here for completeness of the panel rework description).
- Note: calls made by subagents created before this version was loaded have no
  parent attribution — they count in the overall totals but not in any chat's
  figure.

## 1.1.0

- The settings panel was redesigned into a reference card layout: each
  credential in its own card with a "configured/not set" badge, a masked
  preview of the stored value (first 5 + last 4 characters of the token),
  "Save" and "Clear" buttons for each section ("Clear" removes the value from
  the credential store), a result line next to the buttons, and a
  reset-statistics section in the same card style.
- Full RU/EN localization of every new string; other languages read EN through
  the locale service fallback.
- Host: `auth-status` now returns masked previews; new `credential-clear`
  action; `credentials-set` immediately validates the pair with a real
  reconciliation after saving.

## 1.0.0

- First release: captures every model call through the `llm/stream` waterfall,
  joins it to the a6api billing log by token identity, reports actual charges
  (quota / 500,000 = USD) instead of a price-table estimate, refreshes the
  exchange rate daily (open.er-api.com, 1-hour cache), shows a "Today / All
  time" block in the sidebar footer and the current chat's cost in the composer
  tool row, includes per-channel and per-day breakdowns on the settings page, a
  two-step confirmed statistics reset, and the `a6_spend` agent tool.
