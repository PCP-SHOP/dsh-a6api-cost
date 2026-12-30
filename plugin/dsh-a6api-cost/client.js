// Browser half of dsh-a6api-cost.
//
// Three seats, all read-only except the settings reset:
//   1. `conversation.composer.dock` — this session's actual a6api cost in the
//      statistics line under the chat card, hugging the right edge.
//   2. `sidebar.footer.action` — today's, this month's AND all-time actual
//      spend, always visible above the settings trigger.
//   3. `plugins.bundle.config` (keyed by package name) — the full panel:
//      credentials, breakdowns, reset — on the bundle's own page in the
//      plugin manager, where official bundles keep theirs.
//
// Language: the host locale service resolves the active language; we ship
// exactly two dictionaries (ru, en). The service's fallback chain always ends
// at `en`, so any language other than RU reads EN — the required behaviour.
window.__ModuleLoader__.load({
  id: 'dsh-a6api-cost',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const API = '/dsh-a6api-cost/api'
    const NS = 'dsh-a6api-cost'

    const DICT_EN = {
      'dock.title': 'Actual a6api spend for this chat',
      'dock.calls': '{n} matched call{n2}',
      'dock.subTitle': 'Spent by subagents spawned from this chat ({n} matched calls) — shown in parentheses; not included in the figure on the left',
      'sidebar.today': 'Today',
      'sidebar.month': 'In {month}:',
      'sidebar.all': 'Total:',
      'month.1': 'January',
      'month.2': 'February',
      'month.3': 'March',
      'month.4': 'April',
      'month.5': 'May',
      'month.6': 'June',
      'month.7': 'July',
      'month.8': 'August',
      'month.9': 'September',
      'month.10': 'October',
      'month.11': 'November',
      'month.12': 'December',
      'sidebar.title': 'Actually charged by a6api',
      'cred.title': 'a6api credentials',
      'intro': 'Shows what a6api actually charged you: under the chat — this conversation, in the left panel — today, the current month and total. Setup: enter the token and User ID below, click Apply, restart DSH.',
      'cred.desc': 'Enter the access token and the numeric account id from the a6api console, then click Apply. Both are required; values are stored in the host credential store and never shown again.',
      'cred.token': 'System access token',
      'cred.tokenDesc': 'Save the system access token from the A6API console under Personal Settings → Security settings → System Access Token. The token is stored as a credential, never in plugin configuration.',
      'cred.tokenPlaceholder': 'Paste the system access token',
      'cred.userId': 'User ID',
      'cred.userIdDesc': 'The decimal user ID shown in the same A6API settings page.',
      'cred.userIdPlaceholder': 'e.g. 1024',
      'cred.stored': 'Stored value:',
      'cred.configured': 'Configured',
      'cred.notset': 'Not set',
      'cred.save': 'Save',
      'cred.clear': 'Clear',
      'cred.tokenSaved': 'Access token saved.',
      'cred.userIdSaved': 'User ID saved.',
      'cred.cleared': 'Value cleared.',
      'cred.nothing': 'Nothing to save — paste a value first.',
      'cred.apply': 'Apply credentials',
      'cred.set': 'configured',
      'cred.rejected': 'a6api rejected these credentials — figures stay dashed until a working pair is stored. Details: ',
      'cred.saved': 'Saved. Figures update after the next reconciliation.',
      'section.title': 'a6api Cost',
      'reset.title': 'Reset statistics',
      'reset.desc': 'Deletes captured calls and the billing-log cache on this machine. The a6api account is untouched.',
      'reset.button': 'Reset statistics',
      'reset.confirm': 'Really reset? This cannot be undone.',
      'reset.confirmButton': 'Yes, reset everything',
      'reset.done': 'Statistics reset.',
      'reset.failed': 'Reset failed: {error}',
      'status.error': 'Last reconciliation failed: ',
      'status.ok': 'Last reconciliation: ',
    }
    const DICT_RU = {
      'dock.title': 'Фактический расход a6api за этот чат',
      'dock.calls': '{n} сверенных вызов{plural}',
      'dock.subTitle': 'Потратили субагенты, порождённые этим чатом ({n} сверенных вызовов) — показано в скобках; в цифре слева не учтено',
      'sidebar.today': 'Сегодня:',
      'sidebar.month': 'За {month}:',
      'sidebar.all': 'Всего:',
      'month.1': 'январь',
      'month.2': 'февраль',
      'month.3': 'март',
      'month.4': 'апрель',
      'month.5': 'май',
      'month.6': 'июнь',
      'month.7': 'июль',
      'month.8': 'август',
      'month.9': 'сентябрь',
      'month.10': 'октябрь',
      'month.11': 'ноябрь',
      'month.12': 'декабрь',
      'sidebar.title': 'Списано a6api по факту',
      'cred.title': 'Учётные данные a6api',
      'intro': 'Показывает, сколько a6api списал фактически: под чатом — за текущий диалог, в левой панели — за сегодня, за текущий месяц и всего. Настройка: введите ниже токен и User ID, нажмите «Применить», перезапустите DSH.',
      'cred.desc': 'Введите токен доступа и числовой id аккаунта из консоли a6api и нажмите «Применить». Нужны оба значения; они сохраняются в хранилище учётных данных и больше не показываются.',
      'cred.token': 'Системный токен доступа',
      'cred.tokenDesc': 'Сохраните системный токен доступа из консоли A6API: Личные настройки → Настройки безопасности → Системный токен доступа. Токен хранится как учётные данные, никогда в конфигурации плагина.',
      'cred.tokenPlaceholder': 'Вставьте системный токен доступа',
      'cred.userId': 'User ID',
      'cred.userIdDesc': 'Числовой id аккаунта с той же страницы настроек A6API.',
      'cred.userIdPlaceholder': 'например 1024',
      'cred.stored': 'Сохранённое значение:',
      'cred.configured': 'Задано',
      'cred.notset': 'Не задано',
      'cred.save': 'Сохранить',
      'cred.clear': 'Очистить',
      'cred.tokenSaved': 'Токен доступа сохранён.',
      'cred.userIdSaved': 'User ID сохранён.',
      'cred.cleared': 'Значение очищено.',
      'cred.nothing': 'Нечего сохранять — сначала вставьте значение.',
      'cred.apply': 'Применить учётные данные',
      'cred.set': 'задано',
      'cred.rejected': 'a6api отклонил эти учётные данные — цифры останутся прочерками, пока не будет сохранена рабочая пара. Подробности: ',
      'cred.saved': 'Сохранено. Цифры обновятся при следующей сверке.',
      'section.title': 'a6api Cost',
      'reset.title': 'Сбросить статистику',
      'reset.desc': 'Удаляет все захваченные вызовы и кэш биллинг-лога a6api на этой машине. Захват начнётся с нуля; сам аккаунт a6api не затрагивается.',
      'reset.button': 'Сбросить статистику',
      'reset.confirm': 'Точно сбросить? Это действие нельзя отменить.',
      'reset.confirmButton': 'Да, сбросить всё',
      'reset.done': 'Статистика сброшена.',
      'reset.failed': 'Сброс не удался: {error}',
      'status.error': 'Последняя сверка не удалась: ',
      'status.ok': 'Последняя сверка: ',
    }

    function callApi(payload) {
      return fetch(API, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      }).then((r) => r.json())
    }

    // Poll helper: fetches on mount, then every intervalMs while mounted.
    // Stops while the document is hidden — a window nobody looks at should not
    // burn requests on a figure nobody can see; returning to it refetches.
    function usePoll(makeRequest, deps, intervalMs) {
      const [data, setData] = React.useState(null)
      React.useEffect(function () {
        let alive = true
        let busy = false
        let timer = null
        function tick() {
          if (!alive || busy || document.hidden) return
          const request = makeRequest()
          if (!request) return
          busy = true
          callApi(request)
            .then((json) => { if (alive) setData(json) })
            .catch(() => { /* keep the last figure on screen */ })
            .finally(() => { busy = false })
        }
        function schedule() { timer = setInterval(tick, intervalMs) }
        tick()
        schedule()
        const onVisible = function () { if (!document.hidden) tick() }
        document.addEventListener('visibilitychange', onVisible)
        return function () {
          alive = false
          clearInterval(timer)
          document.removeEventListener('visibilitychange', onVisible)
        }
      }, deps)
      return data
    }

    // Re-render on language switch: `t` reads the locale snapshot at call
    // time, so a component only needs one rerender to speak the new language.
    function useLocaleRevision(locale) {
      const [rev, setRev] = React.useState(0)
      React.useEffect(function () {
        if (!locale || typeof locale.subscribe !== 'function') return undefined
        return locale.subscribe(function () { setRev(function (r) { return r + 1 }) })
      }, [locale])
      return rev
    }

    // Rubles read the Russian way: the unit goes AFTER the number ("96.5 р."),
    // and the decimal separator is a comma. Currencies that put their symbol
    // before the number ($, €) keep that order.
    function fmt(amount, currency) {
      if (typeof amount !== 'number' || !Number.isFinite(amount)) return null
      // Rounding tiers for rubles, as specified: under 10 — kopecks (2),
      // 10–100 — one decimal, over 100 — whole rubles. Other currencies keep
      // the generic scheme (4 digits below one unit, else 2, else 0).
      const digits = currency === 'RUB'
        ? (amount >= 100 ? 0 : amount >= 10 ? 1 : 2)
        : (amount >= 100 ? 0 : amount >= 1 ? 2 : 4)
      const floor = Math.pow(10, -digits)
      let body
      if (amount > 0 && amount < floor) body = '<' + floor.toFixed(digits)
      else body = amount.toFixed(digits)
      if (currency === 'RUB') return body.replace('.', ',') + ' руб.'
      const symbol = currency === 'USD' ? '$' : currency === 'EUR' ? '€' : (currency + ' ')
      return symbol + body
    }

    // Same colours the host theme publishes; no hardcoded palette of our own.
    const label2 = 'var(--dsw-alias-label-2, var(--dsw-text-secondary, inherit))'
    const label3 = 'var(--dsw-alias-label-3, var(--dsw-text-tertiary, inherit))'
    const danger = 'var(--dsw-alias-state-error-primary, #e5484d)'

    const pillStyle = {
      display: 'inline-flex', alignItems: 'center', gap: 6,
      font: 'inherit', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap',
      color: label2, background: 'transparent', border: 'none',
      borderRadius: 999, padding: '1px 8px', cursor: 'pointer', maxWidth: '100%',
    }
    // ── seat 1: this session's cost, in the composer dock ───────────────────
    // The seat lives in `conversation.composer.dock` — DSH's own statistics
    // line below the composer card, shared with ContextMeter (the context
    // ring + percent that follows us in the same centered flex row). The
    // block hugs the right edge via margin-left:auto and takes exactly its
    // own width: a width:100% here would squeeze the meter out of the line.
    const rowStyle = {
      display: 'flex', justifyContent: 'flex-end', alignItems: 'center',
      minWidth: 0, boxSizing: 'border-box', marginLeft: 'auto',
      padding: '0 12px', marginTop: -6,
    }
    const lineStyleStatic = { display: 'flex', alignItems: 'baseline', gap: 6, width: '100%' }
    const labelStyleStatic = { color: label3, flexShrink: 0, font: '13px/20px var(--dsw-font-family)' }
    const valueStyleStatic = { fontWeight: 500, fontVariantNumeric: 'tabular-nums', font: '13px/20px var(--dsw-font-family)', color: label2 }
    const descStyle = {
      font: '12px/18px var(--dsw-font-family)', color: label3,
      overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
    }

    // ── seat 1: this session's cost, in the composer dock ───────────────────
    function SessionCost(props) {
      const sessionId = props.sessionId || (props.session && props.session.sessionId)
      const t = props.t
      useLocaleRevision(props.locale)
      const data = usePoll(function () {
        return sessionId ? { action: 'session-cost', sessionId } : null
      }, [sessionId], 5000)
      if (!sessionId) return null
      // No configured credentials → the figures cannot refresh, so they read
      // as dashes rather than a stale fact.
      if (data && data.authOk === false) {
        return h('div', { className: 'dsha6-dock', style: rowStyle },
          h('span', { style: pillStyle, title: t('dock.title') }, h('span', null, '—')))
      }
      const figure = (data && data.matched === 0) ? '—' : (fmt(data && data.amount, data && data.currency) || (data && data.usd > 0 ? '$' + data.usd.toFixed(4) : null))
      if (!figure) return null
      const calls = data && data.matched > 0 ? data.matched : null
      const title = t('dock.title') + (calls
        ? ' — ' + t('dock.calls', { n: calls, n2: calls > 1 ? 's' : '', plural: calls === 1 ? '' : (calls % 10 === 1 && calls % 100 !== 11 ? '' : (calls % 10 >= 2 && calls % 10 <= 4 && (calls % 100 < 10 || calls % 100 >= 20)) ? 'а' : 'ов') })
        : '')
      // The chat's own figure, plus the share its subagents spent — smaller,
      // in parentheses, only when there is something to show.
      const sub = data && data.sub && data.sub.matched > 0
        ? h('span', {
            style: { ...pillStyle, font: '11px/16px var(--dsw-font-family)', color: label3, cursor: 'default' },
            title: t('dock.subTitle', { n: data.sub.matched }),
          }, '(' + (fmt(data.sub.amount, data.currency) || (data.sub.usd > 0 ? '$' + data.sub.usd.toFixed(4) : '—')) + ')')
        : null
      return h('div', { className: 'dsha6-dock', style: rowStyle },
        h('span', { style: pillStyle, title }, h('span', null, figure)),
        sub)
    }

    // ── seat 2: today + this month + total, in the sidebar footer ───────────
    // Three stacked rows: the rail is narrow and one line does not fit.
    function SidebarSpend(props) {
      const t = props.t
      useLocaleRevision(props.locale)
      const data = usePoll(function () { return { action: 'periods' } }, [], 15000)
      if (!data) return null
      const cur = data.currency
      // Current calendar month name in the active language: the label reads
      // "За декабрь:" / "In December:" instead of a generic "Месяц".
      const monthName = t('month.' + (new Date().getMonth() + 1))
      const monthLabel = t('sidebar.month', { month: monthName })
      // No configured credentials → dashes, never a stale figure.
      if (data.authOk === false) {
        return h('div', {
          className: 'dsha6-footer', title: t('sidebar.title'),
          style: {
            display: 'flex', flexDirection: 'column', gap: 2, boxSizing: 'border-box',
            margin: '4px -4px', padding: '4px 12px', borderRadius: 12,
            color: label2, width: '100%', overflow: 'hidden', font: 'inherit',
          },
        },
          h('div', { key: 'd', style: lineStyleStatic }, h('span', { style: labelStyleStatic }, t('sidebar.today')), h('span', { style: valueStyleStatic }, '—')),
          h('div', { key: 'm', style: lineStyleStatic }, h('span', { style: labelStyleStatic }, monthLabel), h('span', { style: valueStyleStatic }, '—')),
          h('div', { key: 'a', style: lineStyleStatic }, h('span', { style: labelStyleStatic }, t('sidebar.all')), h('span', { style: valueStyleStatic }, '—')))
      }
      const day = (data.calls && data.calls.day === 0) ? '—' : (fmt(data.amounts && data.amounts.day, cur) || (data.periods && data.periods.day > 0 ? '$' + data.periods.day.toFixed(4) : null))
      const month = (data.calls && data.calls.month === 0) ? '—' : (fmt(data.amounts && data.amounts.month, cur) || (data.periods && data.periods.month > 0 ? '$' + data.periods.month.toFixed(4) : null))
      const all = (data.calls && data.calls.all === 0) ? '—' : (fmt(data.amounts && data.amounts.all, cur) || (data.periods && data.periods.all > 0 ? '$' + data.periods.all.toFixed(4) : null))
      // Statistics start date (DD-MM-YYYY), shown in parentheses after the
      // all-time figure — small and dimmer, it annotates, not competes.
      const since = typeof data.since === 'number' && data.since > 0
        ? new Date(data.since).toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric' })
        : null
      if (!day && !all) return null
      const lineStyle = { display: 'flex', alignItems: 'baseline', gap: 6, width: '100%' }
      const labelStyle = { color: label3, flexShrink: 0, font: '13px/20px var(--dsw-font-family)' }
      const valueStyle = { fontWeight: 500, fontVariantNumeric: 'tabular-nums', font: '13px/20px var(--dsw-font-family)', color: label2 }
      const sinceStyle = { ...valueStyle, fontWeight: 400, fontSize: 11, color: label3 }
      const rows = []
      if (day) rows.push(h('div', { key: 'd', style: lineStyle },
        h('span', { key: 'l', style: labelStyle }, t('sidebar.today')),
        h('span', { key: 'v', style: valueStyle }, day)))
      if (month) rows.push(h('div', { key: 'm', style: lineStyle },
        h('span', { key: 'l', style: labelStyle }, monthLabel),
        h('span', { key: 'v', style: valueStyle }, month)))
      if (all) rows.push(h('div', { key: 'a', style: lineStyle },
        h('span', { key: 'l', style: labelStyle }, t('sidebar.all')),
        h('span', { key: 'v', style: valueStyle }, all),
        since ? h('span', { key: 's', style: sinceStyle }, ' (c ' + since + ')') : null))
      return h('div', {
        className: 'dsha6-footer', title: t('sidebar.title'),
        style: {
          display: 'flex', flexDirection: 'column', gap: 2, boxSizing: 'border-box',
          margin: '4px -4px', padding: '4px 12px', borderRadius: 12,
          color: label2, width: '100%', overflow: 'hidden', font: 'inherit',
        },
      }, rows)
    }

    // ── seat 3: the plugin's page in the plugin manager ─────────────────────
    // The keyed `plugins.bundle.config` seat renders on the dsh-a6api-cost
    // bundle's page in the plugin manager (between its description and its
    // rows) — exactly where a reader of this plugin looks for its controls.
    // Owns three things:
    // credential inputs (masked, one-way browser → host), the reset button
    // behind a two-step confirmation, and the reconcile status line.
    function PluginPanel(props) {
      const t = props.t
      useLocaleRevision(props.locale)
      const [status, setStatus] = React.useState(null)
      const [msg, setMsg] = React.useState(null) // { ok, text, field }
      const [confirming, setConfirming] = React.useState(false)
      const [busy, setBusy] = React.useState(false)
      // One draft input per field; two separate states so each section saves
      // independently, like the reference panel's per-section Save buttons.
      const [token, setToken] = React.useState('')
      const [userId, setUserId] = React.useState('')

      const loadStatus = React.useCallback(function () {
        return callApi({ action: 'auth-status' }).then(function (json) {
          if (json) setStatus(json)
        }).catch(function () { /* keep the last status */ })
      }, [])
      React.useEffect(function () { loadStatus() }, [loadStatus])

      const saveField = function (field, value) {
        if (!value) return
        setBusy(true)
        setMsg(null)
        const payload = field === 'token' ? { token: value } : { userId: value }
        callApi({ action: 'credentials-set', ...payload })
          .then(function (json) {
            if (!json || json.ok === false) {
              setMsg({ ok: false, text: (json && json.error) || 'unknown error', field })
            } else if (json.verified === false) {
              setMsg({ ok: false, text: t('cred.rejected') + (json.verification && json.verification.error ? ' ' + json.verification.error : ''), field })
            } else {
              setMsg({ ok: true, text: t(field === 'token' ? 'cred.tokenSaved' : 'cred.userIdSaved'), field })
              if (field === 'token') setToken(''); else setUserId('')
            }
            setStatus(json)
          })
          .catch(function (e) { setMsg({ ok: false, text: e && e.message ? e.message : String(e), field }) })
          .finally(function () { setBusy(false) })
      }
      const clearField = function (field) {
        setBusy(true)
        setMsg(null)
        callApi({ action: 'credential-clear', field })
          .then(function (json) {
            if (!json || json.ok === false) setMsg({ ok: false, text: (json && json.error) || 'unknown error', field })
            else {
              setMsg({ ok: true, text: t('cred.cleared'), field })
              if (field === 'token') setToken(''); else setUserId('')
            }
            setStatus(json)
          })
          .catch(function (e) { setMsg({ ok: false, text: e && e.message ? e.message : String(e), field }) })
          .finally(function () { setBusy(false) })
      }
      const doReset = function () {
        setBusy(true)
        setMsg(null)
        callApi({ action: 'reset', confirm: true })
          .then(function (json) {
            if (!json || json.ok === false) setMsg({ ok: false, text: (json && json.error) || 'unknown', field: 'reset' })
            else setMsg({ ok: true, text: t('reset.done'), field: 'reset' })
            setConfirming(false)
          })
          .catch(function (e) { setMsg({ ok: false, text: e && e.message ? e.message : String(e), field: 'reset' }) })
          .finally(function () { setBusy(false) })
      }

      const auth = status && status.auth
      const success = 'var(--dsw-alias-state-success-primary, #46a758)'
      const info = 'var(--dsw-alias-state-info-primary, #4c6ef5)'
      const card = {
        border: '1px solid var(--dsw-alias-border-l1, currentColor)', borderRadius: 12,
        padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 8,
        background: 'transparent', boxSizing: 'border-box',
      }
      const headRow = { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }
      const cardTitle = { fontWeight: 500, font: '14px/20px var(--dsw-font-family)', color: label2 }
      const dot = { width: 7, height: 7, borderRadius: '50%', flexShrink: 0 }
      const statusBadge = function (configured) {
        return h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 6, font: '12px/16px var(--dsw-font-family)', color: configured ? success : label3, flexShrink: 0 } },
          h('span', { style: { ...dot, background: configured ? success : label3 } }),
          configured ? t('cred.configured') : t('cred.notset'))
      }
      const storedLine = function (preview) {
        return h('div', { style: { ...descStyle, whiteSpace: 'normal' } },
          preview ? t('cred.stored') + ' ' + preview : null)
      }
      const inputStyle = {
        font: 'inherit', color: label2, background: 'transparent',
        border: '1px solid var(--dsw-alias-border-l1, currentColor)', borderRadius: 8,
        padding: '6px 10px', width: '100%', boxSizing: 'border-box',
      }
      const saveButton = {
        font: 'inherit', color: '#fff', background: info, textAlign: 'center',
        border: '1px solid ' + info, borderRadius: 8, padding: '5px 16px', cursor: 'pointer',
      }
      const ghostButton = {
        font: 'inherit', color: label2, background: 'transparent', textAlign: 'center',
        border: '1px solid var(--dsw-alias-border-l1, currentColor)', borderRadius: 8, padding: '5px 16px', cursor: 'pointer',
      }
      const errStyle = { ...descStyle, color: danger, whiteSpace: 'normal' }
      const okStyle = { ...descStyle, color: success, whiteSpace: 'normal' }

      // One settings card, the layout mirroring the reference panel: header
      // with the title and the configured badge, the masked stored value, a
      // description, the input, then Save + Clear with an inline result.
      function CredentialCard(opts) {
        const configured = Boolean(auth && auth[opts.field] && auth[opts.field].configured)
        const value = opts.field === 'token' ? token : userId
        const setValue = opts.field === 'token' ? setToken : setUserId
        const fieldMsg = msg && msg.field === opts.field
          ? h('span', { style: msg.ok ? okStyle : errStyle }, msg.text)
          : null
        return h('div', { style: card },
          h('div', { style: headRow },
            h('span', { style: cardTitle }, t(opts.titleKey)),
            statusBadge(configured)),
          storedLine(configured && auth[opts.field] && auth[opts.field].preview),
          h('div', { style: { ...descStyle, whiteSpace: 'normal' } }, t(opts.descKey)),
          h('input', {
            type: 'password', autoComplete: 'off', value,
            inputMode: opts.field === 'userId' ? 'numeric' : undefined,
            placeholder: t(opts.placeholderKey),
            onChange: function (e) { setValue(e.target.value) },
            style: inputStyle,
          }),
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
            h('button', {
              type: 'button', onClick: function () { saveField(opts.field, value) },
              disabled: busy || !value,
              style: saveButton,
            }, t('cred.save')),
            h('button', {
              type: 'button', onClick: function () { clearField(opts.field) },
              disabled: busy || !configured,
              style: ghostButton,
            }, t('cred.clear')),
            fieldMsg))
      }

      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12, padding: '4px 0', maxWidth: 560 } },
        // ── version line: which build this panel drives (host reports it) ──
        status && status.version
          ? h('div', { style: { ...descStyle, fontWeight: 500 } }, 'dsh-a6api-cost v' + status.version)
          : null,
        // ── one-line intro: what this plugin does and how to set it up ──
        h('div', { style: { ...descStyle, whiteSpace: 'normal' } }, t('intro')),
        // ── credentials: two cards, one per value ──
        h(CredentialCard, { field: 'token', titleKey: 'cred.token', descKey: 'cred.tokenDesc', placeholderKey: 'cred.tokenPlaceholder' }),
        h(CredentialCard, { field: 'userId', titleKey: 'cred.userId', descKey: 'cred.userIdDesc', placeholderKey: 'cred.userIdPlaceholder' }),
        // ── reset, same card treatment ──
        h('div', { style: card },
          h('div', { style: headRow }, h('span', { style: cardTitle }, t('reset.title'))),
          h('div', { style: { ...descStyle, whiteSpace: 'normal' } }, t('reset.desc')),
          confirming
            ? h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                h('span', { style: errStyle }, t('reset.confirm')),
                h('button', {
                  type: 'button', onClick: doReset, disabled: busy,
                  style: { ...ghostButton, color: danger, borderColor: danger },
                }, t('reset.confirmButton')),
                h('button', {
                  type: 'button', onClick: function () { setConfirming(false) }, disabled: busy,
                  style: ghostButton,
                }, '✕'),
                msg && msg.field === 'reset' ? h('span', { style: msg.ok ? okStyle : errStyle }, msg.text) : null)
            : h('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
                h('button', {
                  type: 'button', onClick: function () { setConfirming(true) },
                  style: ghostButton,
                }, t('reset.button')),
                msg && msg.field === 'reset' ? h('span', { style: msg.ok ? okStyle : errStyle }, msg.text) : null)),
        // ── reconcile status ──
        status && status.lastError
          ? h('div', { style: errStyle }, t('status.error') + status.lastError)
          : null,
        status && !status.lastError && status.lastRunAt
          ? h('div', { style: okStyle }, t('status.ok') + new Date(status.lastRunAt).toLocaleString())
          : null)
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        const slots = ctx.get('slots')
        const locale = ctx.get('locale')
        if (!slots || typeof slots.inject !== 'function') return
        // Dictionaries first: registration bumps the locale revision, so seats
        // mounted before this ran still pick the texts up. The `locale` inject
        // declaration guarantees the service is here.
        if (locale && typeof locale.register === 'function') {
          ctx.effect(function () { return locale.register(NS, { en: DICT_EN, ru: DICT_RU }) }, 'dsh-a6api-cost: dictionaries')
        }
        const t = locale && typeof locale.bind === 'function' ? locale.bind(NS) : function (key, params) {
          let s = DICT_EN[key] ?? key
          if (params) s = s.replace(/\{(\w+)\}/g, function (m, name) { return name in params ? String(params[name]) : m })
          return s
        }
        const localized = function (options) {
          if (locale) options.locale = NS
          return options
        }

        // Layout experiment (not released): the cost pill moved from the
        // composer tool row (`conversation.input.left`, whose .tools flex
        // container cannot wrap — a full-basis child there overlapped the
        // workspace record) to `conversation.composer.dock`, DSH's own
        // "ambient entries below the composer card" line. It renders as a
        // second line under the tool row, no overlap possible.
        slots.inject('conversation.composer.dock', function () {
          return slots.register(localized({ name: 'conversation.composer.dock', id: 'a6cost', order: 90 }), function (props) { return SessionCost({ ...props, t, locale }) })
        })
        slots.inject('sidebar.footer.action', function () {
          return slots.register(localized({ name: 'sidebar.footer.action', id: 'a6cost', order: 9 }), function (props) { return SidebarSpend({ ...props, t, locale }) })
        })
        // The bundle's own configuration page in the plugin manager: the keyed
        // `plugins.bundle.config` slot renders this panel on the dsh-a6api-cost
        // bundle's page (between its description and its rows) — the same place
        // official bundles keep theirs, instead of a separate tab in the
        // Settings → Plugins section. The key must equal the package name; the
        // page renders only `view: 'page'`, which we ignore — the panel is
        // page-shaped already.
        slots.inject('plugins.bundle.config', function () {
          return slots.register(localized({
            name: 'plugins.bundle.config', key: 'dsh-a6api-cost', order: 10,
          }), function (props) { return PluginPanel({ ...props, t, locale }) })
        })
      },
    }
  },
})
