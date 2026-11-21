/**
 * Question pacing — browser half.
 *
 * Two surfaces over one model:
 *
 * - the asking-level control in the composer tool row, which edits this
 *   Session's override;
 * - a settings section holding the global defaults both knobs fall back to.
 *
 * The countdown itself stays the shipped one. This plugin only decides how long
 * it runs, which is why the control shows a duration rather than counting
 * anything down: the Host owns the deadline and the native question card owns
 * the countdown in its own header (with its own pause).
 */

window.__ModuleLoader__.load({
  id: '@yx333221c/dsh-question-pacing',
  factory(require) {
    const React = require('react')
    const { createPortal } = require('react-dom')
    const h = React.createElement
    const { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } = React

    const ROUTE = '/question-pacing/api/state'
    const ROOT = 'question-pacing'

    /** Level ids, in ascending order of how readily the agent asks. */
    const TIERS = ['minimal', 'rarely', 'balanced', 'often', 'mandatory']

    /** Countdown choices offered by the control, in seconds. */
    const WAITS = [30, 60, 120, 300, 600]

    /**
     * Bilingual copy, in the module rather than the slot locale seat so both
     * surfaces share one table. The package's `locale/*.json` holds the
     * plugin-page metadata a locale switch reads.
     */
    const COPY = {
      en: {
        control: 'Asking',
        triggerAria: label => `Asking level: ${label}`,
        menuAria: 'Asking level and question countdown',
        levelHeader: 'How freely should I ask?',
        waitHeader: 'Question countdown',
        followGlobal: 'Follow the default',
        followGlobalHint: 'Clear this session’s override',
        sessionScope: 'Changes apply to this session only.',
        saving: 'Saving…',
        failed: 'Could not save',
        routeMissing: 'The Host half is not loaded (route 404). Enable Question pacing under Settings → Plugins, then reload the page.',
        loading: 'Loading…',
        pendingNote: 'When it ends the agent continues on its own; the question stays answerable.',
        tiers: {
          minimal: ['Never ask', 'Only when explicitly asked, or before something irreversible.'],
          rarely: ['Ask rarely', 'Only when a missing fact blocks the work and no tool can find it.'],
          balanced: ['Ask sometimes', 'When the answer changes what gets built and the workspace cannot settle it.'],
          often: ['Ask often', 'Before large or hard-to-undo work, and on ambiguous requests.'],
          mandatory: ['Always ask', 'Before acting on any decision that changes the result.'],
        },
        settingsTitle: 'Question pacing',
        settingsLead: 'How freely the agent asks, and how long a question card counts down before the agent continues on its own. A session can override both from the composer.',
        settingsLevel: 'Default asking level',
        settingsWait: 'Default countdown',
        settingsReset: 'Clear the defaults',
        minute: 'min',
        second: 's',
        unanswered: count => `${String(count)} unanswered question${count === 1 ? '' : 's'}`,
        unansweredHint: 'The agent has moved on. Click to reopen the card and answer.',
        reopened: 'Reopened this question.',
        reopenFailed: 'That card is no longer open in this page.',
      },
      zh: {
        control: '提问',
        triggerAria: label => `提问等级：${label}`,
        menuAria: '提问等级与提问倒计时',
        levelHeader: '应该多主动提问？',
        waitHeader: '提问倒计时',
        followGlobal: '跟随默认设置',
        followGlobalHint: '清除本会话的单独设置',
        sessionScope: '修改只作用于本会话。',
        saving: '保存中…',
        failed: '保存失败',
        routeMissing: '宿主半边未加载（路由 404）：请在「设置 → 插件」中启用提问节奏，然后刷新页面。',
        loading: '加载中…',
        pendingNote: '倒计时结束后 agent 会先继续工作，问题仍然可以回答。',
        tiers: {
          minimal: ['不要提问', '仅在你明确要求时，或动手前会造成不可逆后果时。'],
          rarely: ['尽量少问', '只有缺少某个事实、且工具查不到时才问。'],
          balanced: ['适中', '答案会改变产出、且工作区里找不到依据时才问。'],
          often: ['多问', '大改动、难回退的工作前，以及需求有歧义时。'],
          mandatory: ['必须提问', '任何会影响结果的决定，动手前都要问。'],
        },
        settingsTitle: '提问节奏',
        settingsLead: '控制 agent 提问的主动程度，以及提问卡片倒计时的长度（倒计时结束 agent 会先继续工作）。本会话可在输入框工具行单独覆盖。',
        settingsLevel: '默认提问等级',
        settingsWait: '默认倒计时',
        settingsReset: '清除默认设置',
        minute: '分钟',
        second: '秒',
        unanswered: count => `${String(count)} 组未回复的问题`,
        unansweredHint: 'agent 已经先继续工作了。点一下重新打开卡片回答。',
        reopened: '已重新打开这个问题。',
        reopenFailed: '这张卡片在本页已经不再打开。',
      },
    }

    /** Read the active locale id defensively. */
    function safeLocale(locale) {
      try {
        return String(locale?.getLocale?.()?.active ?? '')
      } catch {
        return ''
      }
    }

    /** Subscribe to the locale snapshot so a language switch is reflected live. */
    function useLocaleId(locale) {
      const subscribe = useCallback(listener => {
        if (locale === undefined || typeof locale.subscribe !== 'function') return () => {}
        return locale.subscribe(listener)
      }, [locale])
      const getSnapshot = useCallback(() => safeLocale(locale), [locale])
      return useSyncExternalStore(subscribe, getSnapshot, () => '')
    }

    /** Copy for an active locale id. */
    function copyFor(activeId) {
      return String(activeId ?? '').toLowerCase().startsWith('zh') ? COPY.zh : COPY.en
    }

    /** Whether a value is a known level id. */
    function isTier(value) {
      return typeof value === 'string' && TIERS.includes(value)
    }

    /** A countdown as `45s`, `2 min` / `45 秒`, `2 分钟`. */
    function waitLabel(seconds, copy) {
      const value = Number(seconds)
      if (!Number.isFinite(value) || value <= 0) return ''
      if (value < 60) return `${String(Math.round(value))}${copy.second}`
      const minutes = value / 60
      const text = Number.isInteger(minutes) ? String(minutes) : minutes.toFixed(1)
      return `${text} ${copy.minute}`
    }

    /** GET the Host state, scoped to one session when given. */
    async function readState(sessionId) {
      const query = typeof sessionId === 'string' && sessionId !== ''
        ? `?session=${encodeURIComponent(sessionId)}`
        : ''
      const response = await fetch(`${ROUTE}${query}`, {
        method: 'GET',
        credentials: 'same-origin',
        headers: { accept: 'application/json' },
      })
      if (response.status === 404) {
        const failure = new Error('host-route-missing')
        failure.routeMissing = true
        throw failure
      }
      if (!response.ok) throw new Error(`the Host answered ${response.status}`)
      return response.json()
    }

    /** Retry briefly while the Host route is still absent (plugin just enabled). */
    async function readStateWithRetry(sessionId, attempts = 4) {
      let last
      for (let attempt = 0; attempt < attempts; attempt += 1) {
        try {
          return await readState(sessionId)
        } catch (cause) {
          last = cause
          if (cause?.routeMissing !== true) throw cause
          await new Promise(resolve => setTimeout(resolve, 250 * (attempt + 1)))
        }
      }
      throw last
    }

    /** PUT one patch and resolve with the fresh state. */
    async function writePatch(patch, sessionId) {
      const query = typeof sessionId === 'string' && sessionId !== ''
        ? `?session=${encodeURIComponent(sessionId)}`
        : ''
      const response = await fetch(`${ROUTE}${query}`, {
        method: 'PUT',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ patch, sessionId }),
      })
      const payload = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(payload.detail ?? payload.error ?? `the Host answered ${response.status}`)
      return payload
    }

    /**
     * The state hook both surfaces share. `sessionId` undefined reads and
     * writes the global defaults.
     */
    function usePacing(sessionId) {
      const [state, setState] = useState(null)
      const [error, setError] = useState('')
      const [busy, setBusy] = useState(false)
      const alive = useRef(true)

      useEffect(() => {
        alive.current = true
        return () => { alive.current = false }
      }, [])

      const reload = useCallback(async () => {
        try {
          const data = await readStateWithRetry(sessionId)
          if (!alive.current) return
          setState(data)
          setError('')
        } catch (cause) {
          if (!alive.current) return
          setError(cause?.routeMissing === true ? 'route-missing' : (cause?.message ?? String(cause)))
        }
      }, [sessionId])

      useEffect(() => { void reload() }, [reload])

      const apply = useCallback(async patch => {
        setBusy(true)
        setError('')
        try {
          const data = await writePatch(patch, sessionId)
          if (alive.current) setState(data)
        } catch (cause) {
          if (alive.current) setError(cause?.message ?? String(cause))
        } finally {
          if (alive.current) setBusy(false)
        }
      }, [sessionId])

      return { state, error, busy, apply, reload }
    }

    /** Style vocabulary; theme tokens only, so light and dark both hold. */
    const S = {
      trigger: {
        display: 'inline-flex', alignItems: 'center', gap: 5,
        maxWidth: 190, height: 26, padding: '0 8px', borderRadius: 999,
        border: '1px solid var(--dsw-alias-border-l1)', background: 'transparent',
        color: 'var(--dsw-alias-label-secondary)', font: 'inherit', fontSize: 12,
        cursor: 'pointer', whiteSpace: 'nowrap',
      },
      triggerText: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
      dot: { width: 5, height: 5, borderRadius: '50%', flex: '0 0 auto', background: 'var(--dsw-alias-brand-primary)' },
      caret: { fontSize: 9, opacity: 0.7 },
      menu: {
        position: 'fixed', zIndex: 3200, padding: 4, borderRadius: 10,
        border: '1px solid var(--dsw-alias-border-l2)',
        background: 'var(--dsw-alias-bg-overlay)',
        boxShadow: '0 12px 32px rgba(0,0,0,0.32)',
        color: 'var(--dsw-alias-label-primary)', fontSize: 12,
        maxHeight: '70vh', overflowY: 'auto',
      },
      header: {
        padding: '6px 8px 3px', fontSize: 10.5, letterSpacing: '0.04em',
        textTransform: 'uppercase', color: 'var(--dsw-alias-label-secondary)',
      },
      row: {
        display: 'flex', alignItems: 'flex-start', gap: 8, width: '100%',
        padding: '6px 8px', borderRadius: 6, border: 'none', background: 'transparent',
        color: 'inherit', font: 'inherit', textAlign: 'left', cursor: 'pointer',
      },
      rowCopy: { display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0, flex: '1 1 auto' },
      rowLabel: { fontSize: 12.5, lineHeight: 1.4 },
      rowHint: { fontSize: 11, lineHeight: 1.4, color: 'var(--dsw-alias-label-secondary)' },
      check: { flex: '0 0 auto', width: 12, color: 'var(--dsw-alias-brand-primary)' },
      divider: { height: 1, margin: '4px 2px', background: 'var(--dsw-alias-border-l1)' },
      error: { padding: '4px 8px 6px', fontSize: 11, color: 'var(--dsw-alias-state-error-primary)' },
      note: { padding: '4px 8px 6px', fontSize: 10.5, lineHeight: 1.45, color: 'var(--dsw-alias-label-secondary)' },
      section: { display: 'flex', flexDirection: 'column', gap: 10, color: 'var(--dsw-alias-label-primary)' },
      card: {
        border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 10,
        background: 'var(--dsw-alias-bg-layer-1)', padding: 12,
        display: 'flex', flexDirection: 'column', gap: 14,
      },
      groupTitle: { margin: 0, fontSize: 12.5, fontWeight: 600 },
      chipRow: { display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8 },
      chip: selected => ({
        padding: '4px 10px', borderRadius: 999, font: 'inherit', fontSize: 12, cursor: 'pointer',
        border: `1px solid ${selected ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-border-l1)'}`,
        background: selected ? 'var(--dsw-alias-bg-layer-2)' : 'transparent',
        color: selected ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-label-primary)',
      }),
      hint: { margin: '8px 0 0', fontSize: 11, lineHeight: 1.5, color: 'var(--dsw-alias-label-secondary)' },
      link: {
        alignSelf: 'flex-start', padding: 0, border: 'none', background: 'transparent',
        color: 'var(--dsw-alias-brand-primary)', font: 'inherit', fontSize: 11.5, cursor: 'pointer',
      },
      dock: { display: 'flex', flexDirection: 'column', gap: 2, padding: '2px 2px 4px' },
      dockButton: {
        display: 'inline-flex', alignSelf: 'flex-start', alignItems: 'center', gap: 6,
        padding: '3px 8px', borderRadius: 999, border: 'none', background: 'transparent',
        color: 'var(--dsw-alias-label-secondary)', font: 'inherit', fontSize: 11.5, cursor: 'pointer',
      },
      dockDot: {
        width: 6, height: 6, borderRadius: '50%', flex: '0 0 auto',
        background: 'var(--dsw-alias-state-warn-primary)',
      },
      dockList: {
        display: 'flex', flexDirection: 'column', gap: 1, alignItems: 'flex-start',
        paddingLeft: 10,
      },
      dockItem: {
        display: 'inline-flex', alignItems: 'center', gap: 6, maxWidth: '100%',
        padding: '2px 8px', borderRadius: 6, border: 'none', background: 'transparent',
        color: 'var(--dsw-alias-label-primary)', font: 'inherit', fontSize: 11.5, cursor: 'pointer',
        textAlign: 'left',
      },
      dockIndex: {
        flex: '0 0 auto', minWidth: 14, fontSize: 10.5, textAlign: 'right',
        color: 'var(--dsw-alias-label-secondary)',
      },
      dockItemText: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
      dockNote: { paddingLeft: 10, fontSize: 10.5, color: 'var(--dsw-alias-label-secondary)' },
    }

    /** Hover and focus treatment inline styles cannot express. */
    const STYLE_TEXT = `
.${ROOT}-row:hover { background: var(--dsw-alias-bg-layer-2); }
.${ROOT}-row:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: -2px; }
.${ROOT}-trigger:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
`

    /** One menu row. */
    function Row({ selected, label, hint: rowHint, onClick, disabled }) {
      return h('button', {
        type: 'button',
        role: 'menuitemradio',
        'aria-checked': selected === true,
        className: `${ROOT}-row`,
        disabled,
        onClick,
        style: { ...S.row, opacity: disabled ? 0.55 : 1 },
      },
        h('span', { style: S.rowCopy },
          h('span', { style: S.rowLabel }, label),
          rowHint === undefined ? null : h('span', { style: S.rowHint }, rowHint)),
        h('span', { style: S.check, 'aria-hidden': true }, selected === true ? '✓' : ''))
    }

    /**
     * Anchor the portalled menu under its trigger, flipping up when the menu
     * would leave the viewport. The composer card clips overflow, so the menu
     * must render into the body at fixed coordinates.
     */
    function placeMenu(rect, height, width) {
      const margin = 8
      const flipUp = rect.bottom + 6 + height > window.innerHeight - margin
      const top = flipUp ? Math.max(margin, rect.top - height - 6) : rect.bottom + 6
      const left = Math.min(Math.max(margin, rect.left), window.innerWidth - width - margin)
      return { top, left }
    }

    const MENU_WIDTH = 296
    const MENU_HEIGHT = 430

    /** Stable empty projection value, so the hook never re-subscribes on absence. */
    const EMPTY_ACTIVE = Object.freeze([])

    /** The composer control: asking level and countdown, per session. */
    function makeTrigger(locale) {
      return function PacingTrigger(props) {
        const localeId = useLocaleId(locale)
        const copy = useMemo(() => copyFor(localeId), [localeId])
        const sessionId = props.sessionId === undefined ? undefined : String(props.sessionId)
        const pacing = usePacing(sessionId)
        const [open, setOpen] = useState(false)
        const [placement, setPlacement] = useState({ top: 0, left: 0 })
        const triggerRef = useRef(null)
        const menuRef = useRef(null)

        const state = pacing.state
        const tier = isTier(state?.effective?.tier) ? state.effective.tier : 'balanced'
        const wait = Number(state?.effective?.waitSeconds ?? 120)
        const overridden = state?.effective?.sessionTier === true || state?.effective?.sessionWait === true
        const tierCopy = copy.tiers[tier]

        const openMenu = () => {
          const rect = triggerRef.current?.getBoundingClientRect()
          if (rect !== undefined) setPlacement(placeMenu(rect, MENU_HEIGHT, MENU_WIDTH))
          setOpen(true)
          void pacing.reload()
        }

        useEffect(() => {
          if (!open) return
          const closeOutside = event => {
            if (triggerRef.current?.contains(event.target) === true) return
            if (menuRef.current?.contains(event.target) === true) return
            setOpen(false)
          }
          const onKey = event => {
            if (event.key !== 'Escape') return
            event.stopPropagation()
            setOpen(false)
            triggerRef.current?.focus()
          }
          // A scroll inside the chat list would leave a fixed menu behind its
          // trigger, so the menu closes rather than drifting.
          const onViewportChange = () => { setOpen(false) }
          document.addEventListener('mousedown', closeOutside)
          document.addEventListener('keydown', onKey, true)
          window.addEventListener('resize', onViewportChange)
          window.addEventListener('scroll', onViewportChange, true)
          return () => {
            document.removeEventListener('mousedown', closeOutside)
            document.removeEventListener('keydown', onKey, true)
            window.removeEventListener('resize', onViewportChange)
            window.removeEventListener('scroll', onViewportChange, true)
          }
        }, [open])

        const chooseTier = useCallback(next => {
          setOpen(false)
          void pacing.apply({ scope: 'session', sessionId, tier: next })
        }, [pacing, sessionId])

        const chooseWait = useCallback(next => {
          setOpen(false)
          void pacing.apply({ scope: 'session', sessionId, waitSeconds: next })
        }, [pacing, sessionId])

        const followGlobal = useCallback(() => {
          setOpen(false)
          void pacing.apply({ scope: 'session', sessionId, tier: null, waitSeconds: null })
        }, [pacing, sessionId])

        // Without a session there is nothing to scope an override to, so the
        // control hides rather than editing a value that would apply to nobody.
        const hidden = sessionId === undefined
        const failure = pacing.error === 'route-missing' ? copy.routeMissing
          : pacing.error !== '' ? `${copy.failed}: ${pacing.error}`
            : undefined

        return h(React.Fragment, null,
          h('button', {
            ref: triggerRef,
            type: 'button',
            className: `${ROOT}-trigger`,
            'aria-haspopup': 'menu',
            'aria-expanded': open,
            'aria-label': copy.triggerAria(tierCopy[0]),
            title: `${copy.triggerAria(tierCopy[0])} · ${waitLabel(wait, copy)}`,
            style: { ...S.trigger, display: hidden ? 'none' : 'inline-flex' },
            onClick: () => { if (open) setOpen(false); else openMenu() },
          },
            h('span', { style: S.triggerText }, `${copy.control} · ${tierCopy[0]}`),
            overridden ? h('span', { style: S.dot, 'aria-hidden': true }) : null,
            h('span', { style: S.caret, 'aria-hidden': true }, '▾')),

          open ? createPortal(h('div', {
            ref: menuRef,
            role: 'menu',
            'aria-label': copy.menuAria,
            style: { ...S.menu, top: placement.top, left: placement.left, width: MENU_WIDTH },
          },
            state === null
              ? h('div', { style: S.note }, pacing.error === 'route-missing' ? copy.routeMissing : copy.loading)
              : h(React.Fragment, null,
                h('div', { style: S.header }, copy.levelHeader),
                TIERS.map(id => h(Row, {
                  key: `tier-${id}`,
                  selected: tier === id,
                  label: copy.tiers[id][0],
                  hint: copy.tiers[id][1],
                  disabled: pacing.busy,
                  onClick: () => { chooseTier(id) },
                })),
                h('div', { style: S.divider }),
                h('div', { style: S.header }, copy.waitHeader),
                WAITS.map(seconds => h(Row, {
                  key: `wait-${String(seconds)}`,
                  selected: wait === seconds,
                  label: waitLabel(seconds, copy),
                  disabled: pacing.busy,
                  onClick: () => { chooseWait(seconds) },
                })),
                overridden
                  ? h(React.Fragment, null,
                    h('div', { style: S.divider }),
                    h(Row, {
                      selected: false,
                      label: copy.followGlobal,
                      hint: copy.followGlobalHint,
                      disabled: pacing.busy,
                      onClick: followGlobal,
                    }))
                  : null,
                h('div', { style: S.note }, copy.pendingNote)),
            failure === undefined ? null : h('div', { style: S.error }, failure),
            h('div', { style: S.note }, copy.sessionScope)), document.body) : null)
      }
    }

    /** The settings section: the global defaults an override falls back to. */
    function makeSettings(locale) {
      return function PacingSettings() {
        const localeId = useLocaleId(locale)
        const copy = useMemo(() => copyFor(localeId), [localeId])
        const pacing = usePacing(undefined)
        const state = pacing.state
        const tier = isTier(state?.effective?.tier) ? state.effective.tier : 'balanced'
        const wait = Number(state?.effective?.waitSeconds ?? 120)
        const stored = state?.global ?? {}
        const hasStored = stored.tier !== undefined || stored.waitSeconds !== undefined

        const choose = patch => { void pacing.apply({ scope: 'global', ...patch }) }
        const failure = pacing.error === 'route-missing' ? copy.routeMissing
          : pacing.error !== '' ? `${copy.failed}: ${pacing.error}`
            : undefined

        return h('div', { className: ROOT, style: S.section },
          h('p', { style: { ...S.hint, margin: 0 } }, copy.settingsLead),
          failure === undefined
            ? h('div', { style: S.card },
              h('div', null,
                h('h3', { style: S.groupTitle }, copy.settingsLevel),
                h('div', { style: S.chipRow },
                  TIERS.map(id => h('button', {
                    key: id,
                    type: 'button',
                    'aria-pressed': tier === id,
                    disabled: pacing.busy,
                    style: S.chip(tier === id),
                    title: copy.tiers[id][1],
                    onClick: () => { choose({ tier: id }) },
                  }, copy.tiers[id][0]))),
                h('p', { style: S.hint }, copy.tiers[tier][1])),
              h('div', null,
                h('h3', { style: S.groupTitle }, copy.settingsWait),
                h('div', { style: S.chipRow },
                  WAITS.map(seconds => h('button', {
                    key: String(seconds),
                    type: 'button',
                    'aria-pressed': wait === seconds,
                    disabled: pacing.busy,
                    style: S.chip(wait === seconds),
                    onClick: () => { choose({ waitSeconds: seconds }) },
                  }, waitLabel(seconds, copy)))),
                h('p', { style: S.hint }, copy.pendingNote)),
              hasStored
                ? h('button', {
                  type: 'button',
                  style: S.link,
                  disabled: pacing.busy,
                  onClick: () => { choose({ tier: null, waitSeconds: null }) },
                }, copy.settingsReset)
                : null)
            : h('p', { style: { ...S.hint, margin: 0, color: 'var(--dsw-alias-state-error-primary)' } }, failure))
      }
    }

    /**
     * The dock entry that keeps unanswered questions visible.
     *
     * The composer seat holds ONE request at a time, so a second question — or
     * the same one after its countdown ended — never gets a card of its own; it
     * is reachable only through the `userQuestions` projection. This row is what
     * makes that state visible and reversible, which is why a timed-out question
     * does not quietly disappear behind a newer one.
     */
    function makeDock(locale, panels) {
      return function UnansweredDock(props) {
        const localeId = useLocaleId(locale)
        const copy = useMemo(() => copyFor(localeId), [localeId])
        const sessionId = props.sessionId === undefined ? undefined : String(props.sessionId)
        const active = props.useProjection('userQuestions', view => view?.active ?? EMPTY_ACTIVE)
        const [open, setOpen] = useState(false)
        const [note, setNote] = useState('')

        // Every hook above runs unconditionally; only the output is conditional.
        if (sessionId === undefined || active.length === 0) return null

        const reveal = callId => {
          const shown = panels?.reveal(sessionId, callId) === true
          setNote(shown ? copy.reopened : copy.reopenFailed)
          if (shown) setOpen(false)
        }

        return h('div', { style: S.dock },
          h('button', {
            type: 'button',
            className: `${ROOT}-row`,
            'aria-expanded': open,
            title: copy.unansweredHint,
            style: S.dockButton,
            onClick: () => { setOpen(value => !value); setNote('') },
          },
            h('span', { style: S.dockDot, 'aria-hidden': true }),
            h('span', null, copy.unanswered(active.length)),
            h('span', { style: S.caret, 'aria-hidden': true }, open ? '▴' : '▾')),

          open
            ? h('div', { style: S.dockList }, active.map((row, index) => {
              const first = row.questions?.[0]
              const label = first?.header ?? first?.question ?? String(row.callId)
              return h('button', {
                key: String(row.callId),
                type: 'button',
                className: `${ROOT}-row`,
                style: S.dockItem,
                title: first?.question ?? String(row.callId),
                onClick: () => { reveal(row.callId) },
              },
                h('span', { style: S.dockIndex }, String(index + 1)),
                h('span', { style: S.dockItemText }, String(label)))
            }))
            : null,

          note === '' ? null : h('div', { style: S.dockNote }, note))
      }
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        const Trigger = makeTrigger(ctx.locale)
        const Settings = makeSettings(ctx.locale)
        // The question-card capability is optional: another browser, or a card
        // the projection already closed, simply offers no reveal.
        const panels = ctx.get('userQuestionPanels')
        const Dock = makeDock(ctx.locale, panels)
        // One stylesheet for both surfaces: the hover and focus rules that inline
        // styles cannot express. Inserted once and removed with this plugin's
        // effect, so disabling the plugin leaves no rule behind.
        ctx.effect(() => {
          const element = document.createElement('style')
          element.dataset.questionPacing = ''
          element.textContent = STYLE_TEXT
          document.head.append(element)
          return () => { element.remove() }
        }, 'question-pacing: styles')
        const label = () => copyFor(safeLocale(ctx.locale)).control

        // Composer tool row: this session's override.
        ctx.slots.inject('conversation.input.right', () => ctx.slots.register({
          name: 'conversation.input.right',
          id: 'question-pacing-level',
          order: 6,
          label,
        }, Trigger))

        // Settings: the global defaults.
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'question-pacing',
          order: 55,
          label: () => copyFor(safeLocale(ctx.locale)).settingsTitle,
        }, Settings))

        // Above the composer card: every question still answerable in this
        // Session, including the ones the composer seat is not currently showing.
        ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
          name: 'conversation.input.dock',
          id: 'question-pacing-unanswered',
          order: 30,
          label,
        }, Dock))
      },
    }
  },
})
