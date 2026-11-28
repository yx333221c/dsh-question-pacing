/**
 * Question pacing — browser half.
 *
 * Three surfaces over one model:
 *
 * - the asking-level control in the composer tool row, editing this Session's
 *   override;
 * - a settings section holding the global defaults both knobs fall back to;
 * - a dock row above the composer that counts questions still waiting for an
 *   answer and reopens one.
 *
 * The countdown itself stays the shipped one. This plugin only decides how long
 * it runs, which is why the control shows a duration rather than counting
 * anything down: the Host owns the deadline and the native question card owns
 * the countdown in its own header (with its own pause).
 *
 * Everything reads the shared store below, so a global change made in Settings
 * is visible in a mounted composer control without reopening it.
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
     * Bilingual copy, in the module rather than the slot locale seat so all
     * surfaces share one table. The package's `locale/*.json` holds the
     * plugin-page metadata a locale switch reads.
     *
     * Level labels state exactly what `core.js#tierPolicy` instructs: `minimal`
     * keeps two exceptions, and `mandatory` keeps its "unless told otherwise",
     * because a label that promises more than the prompt delivers is a lie the
     * user cannot see.
     */
    const COPY = {
      en: {
        control: 'Asking',
        triggerAria: label => `How often the agent asks: ${label}`,
        popoverAria: 'Asking level and question countdown',
        levelHeader: 'How freely the agent asks',
        waitHeader: 'Question countdown',
        followGlobal: 'Follow the defaults',
        followGlobalHint: 'Clear both overrides for this session',
        sessionScope: 'Changes apply to this session only.',
        failed: 'Could not save',
        retry: 'Retry',
        routeMissing: 'The Host half is not loaded yet. Enable Question pacing under Settings → Plugins, then reload the page.',
        loading: 'Loading…',
        pendingNote: 'When it ends the agent continues on its own; the question stays answerable.',
        overridden: 'overridden',
        noChoiceSelected: 'Current value',
        tiers: {
          minimal: ['Only when asked', 'When you explicitly ask to be consulted, or before something irreversible.'],
          rarely: ['Ask rarely', 'Only when a missing fact blocks the work and no tool can find it.'],
          balanced: ['Ask sometimes', 'When the answer changes what gets built and the workspace cannot settle it.'],
          often: ['Ask often', 'Before large or hard-to-undo work, and on ambiguous requests.'],
          mandatory: ['Ask at every step', 'Before each step that changes the result, unless you said not to ask.'],
        },
        settingsTitle: 'Question pacing',
        settingsLead: 'How freely the agent asks, and how long a question card counts down before the agent continues on its own. A session can override both from the composer.',
        settingsLevel: 'Default asking level',
        settingsWait: 'Default countdown',
        settingsReset: 'Clear the defaults',
        minute: 'min',
        second: 's',
        unanswered: count => (count === 1 ? '1 unanswered question' : `${String(count)} unanswered questions`),
        unansweredHint: 'The agent has moved on. Choose one to reopen its card.',
        reopened: 'Reopened this question.',
        reopenUnavailable: 'This page holds no card for that question; open the session it belongs to.',
        cacheTitle: 'This will break the prompt cache',
        cacheBody: 'Changing this mid-conversation rewrites the prompt this session starts with, so the cache no longer matches and the next step re-reads the whole prefix instead of the cached part. That step costs one extra full input.',
        // Reference pricing, not this plugin's claim about the user's model:
        // DSH can point at any provider, so the figure has to be named as an
        // example or it is simply wrong for most users.
        cacheExample: 'For scale, deepseek-v4.1-flash bills input : cache-read : output at 1 : 0.02 : 4 CNY per million tokens, so that re-read costs about as much as 50 cached reads of the same size.',
        cacheAdvice: 'Settings holds the default for new sessions, and the switch to turn this warning off.',
        cacheApply: 'Change anyway',
        cacheCancel: 'Cancel',
        cacheWarnSetting: 'Warn before a mid-session change that breaks the prompt cache',
        cacheWarnHint: 'Off means changes apply immediately, at the cost above.',
      },
      zh: {
        control: '提问',
        triggerAria: label => `agent 提问的主动程度：${label}`,
        popoverAria: '提问等级与提问倒计时',
        levelHeader: 'agent 提问的主动程度',
        waitHeader: '提问倒计时',
        followGlobal: '跟随默认设置',
        followGlobalHint: '清除本会话的两项单独设置',
        sessionScope: '修改只作用于本会话。',
        failed: '保存失败',
        retry: '重试',
        routeMissing: '宿主半边尚未加载：请在「设置 → 插件」中启用提问节奏，然后刷新页面。',
        loading: '加载中…',
        pendingNote: '倒计时结束后 agent 会先继续工作，问题仍然可以回答。',
        overridden: '已单独设置',
        noChoiceSelected: '当前值',
        tiers: {
          minimal: ['只在被要求时问', '仅在你明确要求被征询时，或动手前会造成不可逆后果时。'],
          rarely: ['尽量少问', '只有缺少某个事实、且工具查不到时才问。'],
          balanced: ['适中', '答案会改变产出、且工作区里找不到依据时才问。'],
          often: ['多问', '大改动、难回退的工作前，以及需求有歧义时。'],
          mandatory: ['每一步都问', '每个会改变结果的步骤前都问，除非你说过不要问。'],
        },
        settingsTitle: '提问节奏',
        settingsLead: '控制 agent 提问的主动程度，以及提问卡片倒计时的长度（倒计时结束 agent 会先继续工作）。本会话可在输入框工具行单独覆盖。',
        settingsLevel: '默认提问等级',
        settingsWait: '默认倒计时',
        settingsReset: '清除默认设置',
        minute: '分钟',
        second: '秒',
        unanswered: count => `${String(count)} 组未回复的问题`,
        unansweredHint: 'agent 已经先继续工作了。选一条可以重新打开它的卡片。',
        reopened: '已重新打开这个问题。',
        reopenUnavailable: '本页没有这张卡片；请打开它所属的会话。',
        cacheTitle: '这会让提示词缓存失效',
        cacheBody: '对话中途修改会改写本会话请求开头的提示词，前缀与缓存不再一致，下一步要重新读入整段前缀，而不是命中已缓存的部分。这一步会多付一次完整输入的费用。',
        cacheExample: '作为参照：deepseek-v4.1-flash 的输入:缓存读取:输出 = 1:0.02:4（元/百万 token），同样大小的内容，重读一次约等于命中缓存读 50 次的价格。',
        cacheAdvice: '可在设置修改新会话的默认配置及取消警告。',
        cacheApply: '仍然修改',
        cacheCancel: '取消',
        cacheWarnSetting: '对话中途修改导致缓存失效前先提示',
        cacheWarnHint: '关闭后修改立即生效，代价如上。',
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

    /**
     * The effective settings a patch would produce for this session.
     *
     * Mirrors the Host's layering: a named value wins, `null` clears the
     * override so the global value applies, and an absent key keeps what the
     * session already resolves to.
     * @param before - effective settings, including the global layer.
     * @param patch - the change about to be sent.
     * @returns the tier and countdown that would apply afterwards.
     */
    function resultingSettings(before, patch) {
      const globalTier = isTier(before?.globalTier) ? before.globalTier : 'balanced'
      const globalWait = Number(before?.globalWait ?? 120)
      const pick = (named, cleared, current) => {
        if (named === null) return undefined
        if (named !== undefined) return named
        return current
      }
      const tierNamed = patch.tier === undefined ? undefined : (isTier(patch.tier) ? patch.tier : undefined)
      const waitNamed = patch.waitSeconds === undefined ? undefined : Number(patch.waitSeconds)
      const tier = pick(tierNamed, patch.tier, before?.tier)
      const wait = pick(Number.isFinite(waitNamed) ? waitNamed : undefined, patch.waitSeconds, before?.waitSeconds)
      return {
        tier: tier === undefined ? globalTier : tier,
        waitSeconds: wait === undefined ? globalWait : wait,
      }
    }

    /**
     * Whether a write would rewrite the prompt text this plugin injects.
     *
     * The injected section depends only on (tier, countdown), so comparing
     * those two pairs is the same test as comparing the text — without
     * carrying the prompt builder into the browser bundle.
     * @param before - effective settings before the write.
     * @param patch - the change about to be sent.
     * @returns whether the injected section text would differ.
     */
    function wouldRewritePrompt(before, patch) {
      if (before === undefined) return false
      const next = resultingSettings(before, patch)
      return before.tier !== next.tier || before.waitSeconds !== next.waitSeconds
    }

    /** A countdown as `45s` / `45 秒`, or `2 min` / `2 分钟`. */
    function waitLabel(seconds, copy) {
      const value = Number(seconds)
      if (!Number.isFinite(value) || value <= 0) return ''
      if (value < 60) return `${String(Math.round(value))}${copy.second}`
      const minutes = value / 60
      const text = Number.isInteger(minutes) ? String(minutes) : minutes.toFixed(1)
      return `${text} ${copy.minute}`
    }

    /* ------------------------------------------------------------------ *
     * Shared store
     *
     * Both composer and settings surfaces read this one cache, so a global
     * write is reflected in a mounted trigger. Entries are keyed by the
     * session the Host computed `effective` for ('' = global view), and every
     * write refetches the keys that are loaded: a global change moves the
     * effective value of every session that does not override that knob.
     * ------------------------------------------------------------------ */

    const ABSENT = Object.freeze({ status: 'loading' })
    const store = new Map()
    const listeners = new Set()

    /** Notify every mounted surface. */
    function emit() {
      for (const listener of [...listeners]) listener()
    }

    /** Subscribe one surface. */
    function subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    }

    /** The cached entry for one key, never undefined. */
    function entryOf(key) {
      return store.get(key) ?? ABSENT
    }

    /** Session query string for one key. */
    function queryOf(key) {
      return key === '' ? '' : `?session=${encodeURIComponent(key)}`
    }

    /** Fetch one key and cache it. */
    async function fetchKey(key) {
      try {
        const response = await fetch(`${ROUTE}${queryOf(key)}`, {
          method: 'GET',
          credentials: 'same-origin',
          headers: { accept: 'application/json' },
        })
        if (response.status === 404) {
          store.set(key, { status: 'missing' })
          emit()
          return
        }
        if (!response.ok) throw new Error(`the Host answered ${response.status}`)
        const data = await response.json()
        store.set(key, { status: 'ready', data })
      } catch (cause) {
        store.set(key, {
          status: 'error',
          detail: cause?.message ?? String(cause),
        })
      }
      emit()
    }

    /** Fetch every key currently cached, plus one more if it is new. */
    async function refreshAll(extra) {
      const keys = new Set(store.keys())
      keys.add('')
      if (extra !== undefined) keys.add(extra)
      await Promise.all([...keys].map(key => fetchKey(key)))
    }

    /** Write one patch, then refresh what the change could have moved. */
    async function writePatch(patch, key) {
      const response = await fetch(`${ROUTE}${queryOf(key)}`, {
        method: 'PUT',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ patch, sessionId: key === '' ? undefined : key }),
      })
      const payload = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(payload.detail ?? payload.error ?? `the Host answered ${response.status}`)
      if (payload?.effective !== undefined) store.set(key, { status: 'ready', data: payload })
      emit()
      await refreshAll(key)
    }

    /**
     * Subscribe one surface to its key, loading it on first use.
     * @param sessionId - session identity, or undefined for the global view.
     * @returns the cached entry plus a writer that reports failure to the caller.
     */
    function usePacing(sessionId) {
      const key = sessionId === undefined ? '' : String(sessionId)
      const entry = useSyncExternalStore(subscribe, () => entryOf(key), () => ABSENT)
      const [busy, setBusy] = useState(false)
      const [failure, setFailure] = useState('')
      const alive = useRef(true)

      useEffect(() => {
        alive.current = true
        return () => { alive.current = false }
      }, [])

      useEffect(() => {
        if (entry.status !== 'loading') return
        void fetchKey(key)
      }, [entry.status, key])

      const apply = useCallback(async patch => {
        setBusy(true)
        setFailure('')
        try {
          await writePatch(patch, key)
          return true
        } catch (cause) {
          if (alive.current) setFailure(cause?.message ?? String(cause))
          return false
        } finally {
          if (alive.current) setBusy(false)
        }
      }, [key])

      const reload = useCallback(() => { void fetchKey(key) }, [key])

      return { entry, busy, failure, apply, reload }
    }

    /** Style vocabulary; theme tokens only, so light and dark both hold. */
    const S = {
      // Matches the sibling composer chips (model / permission): borderless,
      // 28px high, 13/20 label in the secondary tone.
      trigger: {
        display: 'inline-flex', alignItems: 'center', gap: 4,
        minWidth: 0, maxWidth: 190, height: 28, padding: '0 4px 0 8px',
        border: 'none', borderRadius: 'var(--dsw-radius-sm)', outline: 'none',
        color: 'var(--dsw-alias-label-secondary)',
        font: 'inherit', fontSize: 13, lineHeight: '20px', cursor: 'pointer',
        whiteSpace: 'nowrap',
      },
      triggerText: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
      triggerValue: { flex: '0 0 auto', opacity: 0.75 },
      // The override marker: a state, not an error, so it uses the warn tone
      // already reserved for "something to notice" in this product.
      dot: {
        width: 5, height: 5, borderRadius: '50%', flex: '0 0 auto',
        background: 'var(--dsw-alias-state-warn-primary)',
      },
      // Elevated surface: same material as the shipped dropdowns (no border,
      // the prominent elevation shadow and the l1 elevation stroke).
      popover: {
        position: 'fixed', zIndex: 1100, boxSizing: 'border-box',
        padding: 4, borderRadius: 'var(--dsw-radius-md)',
        border: 0,
        '--dsw-elevation-stroke-color': 'var(--dsw-alias-border-l1)',
        background: 'var(--dsw-alias-bg-overlay)',
        boxShadow: 'var(--dsw-elevation-prominent)',
        color: 'var(--dsw-alias-label-primary)', fontSize: 12,
        // Tall enough that the wrapped zh hints do not force scrolling; the
        // scroll below is the fallback on a short viewport, not the norm.
        maxHeight: 'min(78vh, 580px)', overflowY: 'auto',
      },
      header: {
        padding: '6px 8px 3px', fontSize: 10.5, letterSpacing: '0.04em',
        textTransform: 'uppercase', color: 'var(--dsw-alias-label-secondary)',
      },
      row: {
        display: 'flex', alignItems: 'flex-start', gap: 8, width: '100%',
        padding: '6px 8px', borderRadius: 6, border: 'none',
        color: 'inherit', font: 'inherit', textAlign: 'left', cursor: 'pointer',
      },
      rowCopy: { display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0, flex: '1 1 auto' },
      rowLabel: { fontSize: 12.5, lineHeight: 1.4 },
      rowHint: { fontSize: 11, lineHeight: 1.4, color: 'var(--dsw-alias-label-secondary)' },
      check: { flex: '0 0 auto', width: 12, color: 'var(--dsw-alias-label-primary)' },
      divider: { height: 1, margin: '4px 2px', background: 'var(--dsw-alias-border-l1)' },
      error: { padding: '4px 8px 6px', fontSize: 11, color: 'var(--dsw-alias-state-error-primary)' },
      note: { padding: '4px 8px 6px', fontSize: 10.5, lineHeight: 1.45, color: 'var(--dsw-alias-label-secondary)' },
      section: { display: 'flex', flexDirection: 'column', gap: 10, color: 'var(--dsw-alias-label-primary)' },
      card: {
        border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 'var(--dsw-radius-md)',
        background: 'var(--dsw-alias-bg-layer-1)', padding: 12,
        display: 'flex', flexDirection: 'column', gap: 14,
      },
      groupTitle: { margin: 0, fontSize: 12.5, fontWeight: 600 },
      chipRow: { display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8 },
      chip: selected => ({
        padding: '4px 10px', borderRadius: 999, font: 'inherit', fontSize: 12, cursor: 'pointer',
        border: `0.5px solid ${selected ? 'var(--dsw-alias-border-l2)' : 'var(--dsw-alias-border-l1)'}`,
        color: 'var(--dsw-alias-label-primary)',
        fontWeight: selected ? 600 : 400,
      }),
      hint: { margin: '8px 0 0', fontSize: 11, lineHeight: 1.5, color: 'var(--dsw-alias-label-secondary)' },
      link: {
        alignSelf: 'flex-start', padding: 0, border: 'none', background: 'transparent',
        color: 'var(--dsw-alias-label-primary)', font: 'inherit', fontSize: 11.5, cursor: 'pointer',
        textDecoration: 'underline',
      },
      dock: { display: 'flex', flexDirection: 'column', gap: 2, padding: '2px 2px 4px' },
      // A bordered chip, not bare text: it has to read as a control, and it
      // has to hold that shape over the chat body it floats above.
      dockButton: {
        display: 'inline-flex', alignSelf: 'flex-start', alignItems: 'center', gap: 6,
        padding: '2px 10px', borderRadius: 999,
        border: '0.5px solid var(--dsw-alias-border-l2)',
        color: 'var(--dsw-alias-label-primary)', font: 'inherit', fontSize: 11.5,
        lineHeight: '18px', cursor: 'pointer',
      },
      dockDot: {
        width: 6, height: 6, borderRadius: '50%', flex: '0 0 auto',
        background: 'var(--dsw-alias-state-warn-primary)',
      },
      dockList: {
        display: 'flex', flexDirection: 'column', gap: 1, alignItems: 'flex-start',
        paddingLeft: 10,
        borderLeft: '0.5px solid var(--dsw-alias-border-l1)', marginLeft: 10,
      },
      dockItem: {
        display: 'inline-flex', alignItems: 'center', gap: 6, maxWidth: '100%',
        padding: '2px 8px', borderRadius: 6, border: 'none',
        color: 'var(--dsw-alias-label-primary)', font: 'inherit', fontSize: 11.5, cursor: 'pointer',
        textAlign: 'left',
      },
      dockIndex: {
        flex: '0 0 auto', minWidth: 14, fontSize: 10.5, textAlign: 'right',
        color: 'var(--dsw-alias-label-secondary)',
      },
      dockItemText: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
      dockNote: { paddingLeft: 10, fontSize: 10.5, color: 'var(--dsw-alias-label-secondary)' },
      scrim: {
        position: 'fixed', inset: 0, zIndex: 1200, display: 'flex',
        alignItems: 'center', justifyContent: 'center', padding: '5vh 24px',
        background: 'rgba(0,0,0,0.45)', overscrollBehavior: 'contain',
      },
      dialog: {
        width: 'min(460px, 100%)', display: 'flex', flexDirection: 'column', gap: 10,
        padding: 18, borderRadius: 'var(--dsw-radius-md)',
        border: '0.5px solid var(--dsw-alias-border-l2)',
        background: 'var(--dsw-alias-bg-overlay)',
        boxShadow: 'var(--dsw-elevation-prominent)',
        color: 'var(--dsw-alias-label-primary)',
      },
      dialogTitle: { margin: 0, fontSize: 15, fontWeight: 600, lineHeight: 1.4 },
      dialogBody: { margin: 0, fontSize: 12.5, lineHeight: 1.6, color: 'var(--dsw-alias-label-secondary)' },
      dialogExample: {
        margin: 0, fontSize: 11.5, lineHeight: 1.6,
        color: 'var(--dsw-alias-label-secondary)',
      },
      dialogAdvice: {
        margin: 0, padding: '8px 10px', fontSize: 12, lineHeight: 1.55,
        borderRadius: 6, background: 'var(--dsw-alias-interactive-bg-hover)',
        color: 'var(--dsw-alias-label-primary)',
      },
      dialogActions: {
        display: 'flex', flexWrap: 'wrap', gap: 8, justifyContent: 'flex-end',
        alignItems: 'center', marginTop: 2,
      },
      dialogSecondary: {
        padding: '5px 12px', borderRadius: 999, font: 'inherit', fontSize: 12, cursor: 'pointer',
        border: '0.5px solid var(--dsw-alias-border-l1)',
        color: 'var(--dsw-alias-label-primary)',
      },
      dialogPrimary: {
        padding: '5px 12px', borderRadius: 999, font: 'inherit', fontSize: 12, cursor: 'pointer',
        border: '0.5px solid var(--dsw-alias-state-error-primary)',
        color: 'var(--dsw-alias-state-error-primary)', fontWeight: 600,
      },
      toggleRow: {
        display: 'flex', alignItems: 'flex-start', gap: 10, paddingTop: 2,
      },
      toggle: checked => ({
        flex: '0 0 auto', width: 36, height: 20, borderRadius: 999, padding: 2,
        border: '0.5px solid var(--dsw-alias-border-l2)', cursor: 'pointer',
        display: 'flex', alignItems: 'center',
        justifyContent: checked ? 'flex-end' : 'flex-start',
        background: checked ? 'var(--dsw-alias-interactive-bg-active)' : 'transparent',
        transition: 'background 120ms ease',
      }),
      toggleKnob: checked => ({
        width: 14, height: 14, borderRadius: '50%', display: 'block',
        background: checked ? 'var(--dsw-alias-label-primary)' : 'var(--dsw-alias-label-secondary)',
      }),
    }

    /** Hover and focus treatment inline styles cannot express. */
    const STYLE_TEXT = `
/* Backgrounds live here, not in the inline style objects: an inline background
   beats every selector in this sheet, which is why the first build's :hover
   rules never painted. */
.${ROOT}-trigger { background: transparent; }
.${ROOT}-trigger:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
.${ROOT}-trigger:active:not(:disabled) { background: var(--dsw-alias-interactive-bg-active); }
.${ROOT}-trigger:focus-visible { box-shadow: 0 0 0 2px var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)); }
.${ROOT}-trigger:disabled { cursor: default; opacity: 0.6; }

.${ROOT}-row { background: transparent; }
.${ROOT}-row:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
.${ROOT}-row:active:not(:disabled) { background: var(--dsw-alias-interactive-bg-active); }
.${ROOT}-row:focus-visible { box-shadow: 0 0 0 2px var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)); }

.${ROOT}-chip { background: transparent; }
.${ROOT}-chip:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
.${ROOT}-chip:active:not(:disabled) { background: var(--dsw-alias-interactive-bg-active); }
.${ROOT}-chip:focus-visible { box-shadow: 0 0 0 2px var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)); }
.${ROOT}-chip[data-selected="true"] { background: var(--dsw-alias-interactive-bg-hover); font-weight: 600; }
.${ROOT}-chip[data-selected="true"]:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-active); }
.${ROOT}-chip:disabled { cursor: default; opacity: 0.6; }

/* The dock chip keeps a raised surface so it reads as a control over the chat
   body; hover lightens it rather than replacing the fill. */
.${ROOT}-dock { background: var(--dsw-alias-bg-layer-1); }
.${ROOT}-dock:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
.${ROOT}-dock:active:not(:disabled) { background: var(--dsw-alias-interactive-bg-active); }
.${ROOT}-dock:focus-visible { box-shadow: 0 0 0 2px var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)); }

.${ROOT}-item { background: transparent; }
.${ROOT}-item:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
.${ROOT}-item:active:not(:disabled) { background: var(--dsw-alias-interactive-bg-active); }
.${ROOT}-item:focus-visible { box-shadow: 0 0 0 2px var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)); }
`

    const POPOVER_WIDTH = 296

    /**
     * Where the portalled popover goes.
     *
     * Measured height rather than a guess: the copy wraps differently per
     * language, so a fixed estimate either overlaps the trigger or floats a
     * large gap above it.
     * @param rect - trigger rect.
     * @param height - measured popover height, or 0 before the first paint.
     * @returns fixed coordinates that keep the popover inside the viewport.
     */
    function placePopover(rect, height) {
      const margin = 8
      const width = Math.min(POPOVER_WIDTH, window.innerWidth - margin * 2)
      const below = rect.bottom + 6
      const flipUp = height > 0 && below + height > window.innerHeight - margin
      const top = flipUp
        ? Math.max(margin, rect.top - height - 6)
        : Math.min(below, Math.max(margin, window.innerHeight - height - margin))
      const left = Math.max(margin, Math.min(rect.left, window.innerWidth - width - margin))
      return { top, left, width }
    }

    /** Stable empty projection value, so the hook never re-subscribes on absence. */
    const EMPTY_ACTIVE = Object.freeze([])

    /** One pickable row. */
    function Row({ selected, label, hint: rowHint, onClick, disabled }) {
      return h('button', {
        type: 'button',
        role: 'menuitemradio',
        'aria-checked': selected === true,
        className: `${ROOT}-row`,
        'aria-disabled': disabled === true ? true : undefined,
        onClick: () => { if (disabled !== true) onClick() },
        style: { ...S.row, opacity: disabled === true ? 0.55 : 1 },
      },
        h('span', { style: S.rowCopy },
          h('span', { style: S.rowLabel }, label),
          rowHint === undefined ? null : h('span', { style: S.rowHint }, rowHint)),
        h('span', { style: S.check, 'aria-hidden': true }, selected === true ? '✓' : ''))
    }

    /** The composer control: asking level and countdown, per session. */
    function makeTrigger(locale) {
      return function PacingTrigger(props) {
        const activeLocale = useLocaleId(locale)
        const copy = useMemo(() => copyFor(activeLocale), [activeLocale])
        const sessionId = props.sessionId === undefined ? undefined : String(props.sessionId)
        const pacing = usePacing(sessionId)
        const [open, setOpen] = useState(false)
        const [placement, setPlacement] = useState({ top: 0, left: 0, width: POPOVER_WIDTH })
        // A write waiting on the cache warning; null when nothing is pending.
        const [pending, setPending] = useState(null)
        const triggerRef = useRef(null)
        const popoverRef = useRef(null)

        const data = pacing.entry.status === 'ready' ? pacing.entry.data : undefined
        const tier = isTier(data?.effective?.tier) ? data.effective.tier : 'balanced'
        const wait = Number(data?.effective?.waitSeconds ?? 120)
        const overridden = data?.effective?.sessionTier === true || data?.effective?.sessionWait === true
        const tierCopy = copy.tiers[tier]

        // A default is only a guess until the Host answers, so the trigger says
        // so instead of presenting an unverified value as the current one.
        const unavailable = pacing.entry.status === 'missing'
        const failed = pacing.entry.status === 'error' || pacing.failure !== ''
        const detail = pacing.failure !== '' ? pacing.failure : pacing.entry.detail
        const label = data === undefined ? copy.control : `${copy.control} · ${tierCopy[0]}`
        const stateText = unavailable ? copy.routeMissing
          : failed ? `${copy.failed}${detail === undefined ? '' : `: ${detail}`}`
            : undefined

        const openMenu = () => {
          const rect = triggerRef.current?.getBoundingClientRect()
          if (rect !== undefined) setPlacement(placePopover(rect, 0))
          setOpen(true)
        }

        // Measure after the first paint, then place from the real height.
        useEffect(() => {
          if (!open) return
          const rect = triggerRef.current?.getBoundingClientRect()
          const height = popoverRef.current?.offsetHeight ?? 0
          if (rect !== undefined) setPlacement(placePopover(rect, height))
        }, [open, copy])

        useEffect(() => {
          if (!open) return
          popoverRef.current?.focus()
          const closeOutside = event => {
            if (triggerRef.current?.contains(event.target) === true) return
            if (popoverRef.current?.contains(event.target) === true) return
            setOpen(false)
          }
          const onKey = event => {
            if (event.key === 'Escape') {
              event.stopPropagation()
              setOpen(false)
              triggerRef.current?.focus()
              return
            }
            // Roving focus over the rows, so the popover is keyboard-operable.
            if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
            const rows = [...(popoverRef.current?.querySelectorAll(`.${ROOT}-row:not([aria-disabled="true"])`) ?? [])]
            if (rows.length === 0) return
            event.preventDefault()
            const at = rows.indexOf(document.activeElement)
            const next = at === -1
              ? (event.key === 'ArrowDown' ? 0 : rows.length - 1)
              : (at + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length
            rows[next]?.focus()
          }
          const onViewportChange = event => {
            // A scroll INSIDE the popover must not close it: the list is
            // taller than the popover, so drag-scrolling the thumb or the
            // wheel is the normal way to reach the lower rows. Only a scroll
            // of an outer box would leave a fixed popover behind its trigger.
            if (event?.target instanceof Node && popoverRef.current?.contains(event.target) === true) return
            setOpen(false)
          }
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

        // A pick keeps the popover open: the two knobs are one decision, and a
        // save failure has to stay visible where it happened.
        // Blank means no prompt has been accepted yet, so no prefix cache
        // exists to break — warning there would only teach dismissal.
        const blank = useSessionBlank(props.useSession)
        const primed = blank === false

        // One write path: every pick decides here whether it can cost a
        // re-read, and a session that already has no cache to lose skips it.
        const commit = useCallback(async patch => {
          if (data !== undefined && primed && data.effective?.warnOnCacheReset !== false
            && wouldRewritePrompt(data.effective, patch)) {
            setPending(patch)
            return
          }
          await pacing.apply(patch)
        }, [data, pacing, primed])

        const chooseTier = async next => {
          if (next === tier && data?.effective?.sessionTier === true) return
          // Picking the inherited value must not create a no-op override.
          const inherited = next === (isTier(data?.global?.tier) ? data.global.tier : 'balanced')
          await commit({ scope: 'session', sessionId, tier: inherited ? null : next })
        }

        const chooseWait = async next => {
          const inherited = next === Number(data?.global?.waitSeconds ?? 120)
          await commit({ scope: 'session', sessionId, waitSeconds: inherited ? null : next })
        }

        const followGlobal = async () => {
          await commit({ scope: 'session', sessionId, tier: null, waitSeconds: null })
        }

        // Without a session there is nothing to scope an override to, so the
        // control hides rather than editing a value that would apply to nobody.
        const hidden = sessionId === undefined
        const title = stateText ?? `${copy.triggerAria(tierCopy[0])} · ${waitLabel(wait, copy)}`
        // A stored duration outside the offered choices still has to be visible.
        const waitChoices = WAITS.includes(wait) ? WAITS : [...WAITS, wait].sort((a, b) => a - b)

        return h(React.Fragment, null,
          h('button', {
            ref: triggerRef,
            type: 'button',
            className: `${ROOT}-trigger`,
            'aria-haspopup': 'dialog',
            'aria-expanded': open,
            'aria-label': copy.triggerAria(tierCopy[0]),
            'aria-invalid': failed ? true : undefined,
            title,
            style: {
              ...S.trigger,
              display: hidden ? 'none' : 'inline-flex',
              color: failed ? 'var(--dsw-alias-state-error-primary)' : S.trigger.color,
            },
            onClick: () => { if (open) setOpen(false); else openMenu() },
          },
            h('span', { style: S.triggerText }, label),
            h('span', { style: S.triggerValue }, waitLabel(wait, copy)),
            overridden
              ? h('span', { style: S.dot, 'aria-hidden': true, title: copy.overridden })
              : null),

          open ? createPortal(h('div', {
            ref: popoverRef,
            role: 'dialog',
            tabIndex: -1,
            'aria-label': copy.popoverAria,
            className: ROOT,
            style: {
              ...S.popover,
              top: placement.top,
              left: placement.left,
              width: placement.width,
              outline: 'none',
            },
          },
            pacing.entry.status === 'loading'
              ? h('div', { style: S.note }, copy.loading)
              : null,
            unavailable ? h('div', { style: S.error }, copy.routeMissing) : null,

            pacing.entry.status === 'ready'
              ? h(React.Fragment, null,
                h('div', { style: S.header, id: `${ROOT}-level-header` }, copy.levelHeader),
                h('div', { role: 'group', 'aria-labelledby': `${ROOT}-level-header` },
                  TIERS.map(id => h(Row, {
                    key: `tier-${id}`,
                    selected: tier === id,
                    label: copy.tiers[id][0],
                    hint: copy.tiers[id][1],
                    disabled: pacing.busy,
                    onClick: () => { void chooseTier(id) },
                  }))),
                h('div', { style: S.divider }),
                h('div', { style: S.header, id: `${ROOT}-wait-header` }, copy.waitHeader),
                h('div', { role: 'group', 'aria-labelledby': `${ROOT}-wait-header` },
                  waitChoices.map(seconds => h(Row, {
                    key: `wait-${String(seconds)}`,
                    selected: wait === seconds,
                    label: waitLabel(seconds, copy),
                    disabled: pacing.busy,
                    onClick: () => { void chooseWait(seconds) },
                  }))),
                overridden
                  ? h(React.Fragment, null,
                    h('div', { style: S.divider }),
                    h(Row, {
                      selected: false,
                      label: copy.followGlobal,
                      hint: copy.followGlobalHint,
                      disabled: pacing.busy,
                      onClick: () => { void followGlobal() },
                    }))
                  : null,
                h('div', { style: S.note }, `${copy.pendingNote} ${copy.sessionScope}`))
              : null,

            failed
              ? h('div', null,
                h('div', { style: S.error }, `${copy.failed}${detail === undefined ? '' : `: ${detail}`}`),
                h('button', {
                  type: 'button',
                  className: `${ROOT}-row`,
                  style: { ...S.row, fontSize: 11.5 },
                  onClick: () => { pacing.reload() },
                }, copy.retry))
              : null), document.body) : null,

          pending === null ? null : h(CacheWarning, {
            copy,
            onCancel: () => { setPending(null) },
            onApply: () => {
              const patch = pending
              setPending(null)
              void pacing.apply(patch)
            },
          }))
      }
    }

    /** The settings section: the global defaults an override falls back to. */
    function makeSettings(locale) {
      return function PacingSettings() {
        const activeLocale = useLocaleId(locale)
        const copy = useMemo(() => copyFor(activeLocale), [activeLocale])
        const pacing = usePacing(undefined)
        const data = pacing.entry.status === 'ready' ? pacing.entry.data : undefined
        const tier = isTier(data?.effective?.tier) ? data.effective.tier : 'balanced'
        const wait = Number(data?.effective?.waitSeconds ?? 120)
        const stored = data?.global ?? {}
        const hasStored = stored.tier !== undefined || stored.waitSeconds !== undefined
        // The preference is deployment-wide, so the global layer is its only home.
        const warnOn = data?.effective?.warnOnCacheReset !== false
        const failed = pacing.entry.status === 'error' || pacing.failure !== ''
        const detail = pacing.failure !== '' ? pacing.failure : pacing.entry.detail
        const unavailable = pacing.entry.status === 'missing'

        const choose = patch => { void pacing.apply({ scope: 'global', ...patch }) }

        if (unavailable) {
          return h('div', { className: ROOT, style: S.section },
            h('p', { style: { ...S.hint, margin: 0 } }, copy.routeMissing))
        }

        // The controls stay mounted while an error is shown: replacing them
        // would leave the section dead with no way to retry.
        return h('div', { className: ROOT, style: S.section },
          h('p', { style: { ...S.hint, margin: 0 } }, copy.settingsLead),

          failed
            ? h('div', { style: { display: 'flex', gap: 10, alignItems: 'baseline' } },
              h('span', { style: { ...S.hint, margin: 0, color: 'var(--dsw-alias-state-error-primary)' } },
                `${copy.failed}${detail === undefined ? '' : `: ${detail}`}`),
              h('button', {
                type: 'button',
                style: { ...S.link, color: 'var(--dsw-alias-label-secondary)' },
                onClick: () => { pacing.reload() },
              }, copy.retry))
            : null,

          data === undefined
            ? h('p', { style: { ...S.hint, margin: 0 } }, copy.loading)
            : h('div', { style: S.card },
              h('div', null,
                h('h3', { style: S.groupTitle }, copy.settingsLevel),
                h('div', { role: 'group', 'aria-label': copy.settingsLevel, style: S.chipRow },
                  TIERS.map(id => h('button', {
                    key: id,
                    type: 'button',
                    className: `${ROOT}-chip`,
                    'aria-pressed': tier === id,
                    'data-selected': tier === id ? 'true' : undefined,
                    disabled: pacing.busy,
                    style: S.chip(tier === id),
                    title: copy.tiers[id][1],
                    onClick: () => { choose({ tier: id }) },
                  }, copy.tiers[id][0]))),
                h('p', { style: S.hint }, copy.tiers[tier][1])),
              h('div', null,
                h('h3', { style: S.groupTitle }, copy.settingsWait),
                h('div', { role: 'group', 'aria-label': copy.settingsWait, style: S.chipRow },
                  (WAITS.includes(wait) ? WAITS : [...WAITS, wait].sort((a, b) => a - b)).map(seconds => h('button', {
                    key: String(seconds),
                    type: 'button',
                    className: `${ROOT}-chip`,
                    'aria-pressed': wait === seconds,
                    'data-selected': wait === seconds ? 'true' : undefined,
                    disabled: pacing.busy,
                    style: S.chip(wait === seconds),
                    onClick: () => { choose({ waitSeconds: seconds }) },
                  }, waitLabel(seconds, copy)))),
                h('p', { style: S.hint }, copy.pendingNote)),
              h('div', null,
                h('h3', { style: S.groupTitle }, copy.cacheWarnSetting),
                h('div', { style: S.toggleRow },
                  h('button', {
                    type: 'button',
                    role: 'switch',
                    'aria-checked': warnOn,
                    'aria-label': copy.cacheWarnSetting,
                    disabled: pacing.busy,
                    style: S.toggle(warnOn),
                    onClick: () => { choose({ warnOnCacheReset: !warnOn }) },
                  }, h('span', { style: S.toggleKnob(warnOn) })),
                  h('p', { style: { ...S.hint, margin: 0 } }, copy.cacheWarnHint))),
              hasStored
                ? h('button', {
                  type: 'button',
                  style: S.link,
                  disabled: pacing.busy,
                  onClick: () => { choose({ tier: null, waitSeconds: null }) },
                }, copy.settingsReset)
                : null))
      }
    }

    /**
     * Whether this Session has not yet accepted a prompt.
     *
     * `useSession` is a SELECTOR hook, so it must be handed a selector; calling
     * it bare would pass `undefined` where the selector belongs. The
     * availability flag is frozen in a lazy initializer so the hook count
     * cannot change between renders.
     * @param useSession - the slot's session selector hook.
     * @returns true when blank, false when primed, undefined when unknown.
     */
    function useSessionBlank(useSession) {
      const [available] = useState(() => typeof useSession === 'function')
      const selector = useCallback(
        snapshot => (typeof snapshot?.blank === 'boolean' ? snapshot.blank : undefined),
        [],
      )
      if (!available) return undefined
      return useSession(selector)
    }

    /**
     * The confirmation shown before a mid-session change breaks the cache.
     *
     * It renders into the body rather than the composer so the popover closing
     * behind it cannot take the dialog with it. Focus moves to Cancel: the
     * cheap path is never the default, because the expensive one is invisible
     * until the bill arrives.
     */
    function CacheWarning({ copy, onCancel, onApply }) {
      const cancelRef = useRef(null)
      const dialogRef = useRef(null)

      useEffect(() => {
        cancelRef.current?.focus()
        const onKey = event => {
          if (event.key === 'Escape') {
            event.stopPropagation()
            onCancel()
            return
          }
          // Keep Tab inside the dialog: it is modal, and trapping focus is what
          // makes that true for a keyboard user rather than merely visual.
          if (event.key !== 'Tab') return
          const items = [...(dialogRef.current?.querySelectorAll('button') ?? [])]
          if (items.length === 0) return
          const at = items.indexOf(document.activeElement)
          const next = event.shiftKey
            ? (at <= 0 ? items.length - 1 : at - 1)
            : (at === items.length - 1 ? 0 : at + 1)
          event.preventDefault()
          items[next]?.focus()
        }
        document.addEventListener('keydown', onKey, true)
        return () => { document.removeEventListener('keydown', onKey, true) }
      }, [onCancel])

      return createPortal(h('div', {
        className: `${ROOT}-scrim`,
        style: S.scrim,
        onClick: event => { if (event.target === event.currentTarget) onCancel() },
      },
        h('div', {
          ref: dialogRef,
          role: 'alertdialog',
          'aria-modal': true,
          'aria-labelledby': `${ROOT}-cache-title`,
          'aria-describedby': `${ROOT}-cache-body`,
          className: ROOT,
          style: S.dialog,
        },
          h('h2', { id: `${ROOT}-cache-title`, style: S.dialogTitle }, copy.cacheTitle),
          h('p', { id: `${ROOT}-cache-body`, style: S.dialogBody }, copy.cacheBody),
          h('p', { style: S.dialogExample }, copy.cacheExample),
          h('p', { style: S.dialogAdvice }, copy.cacheAdvice),
          // Two actions only. This is a real cost the user is about to pay, and
          // a "never show again" button here turns a decision into a dismissal.
          // The opt-out lives in Settings, where it is a deliberate visit.
          h('div', { style: S.dialogActions },
            h('button', {
              type: 'button',
              ref: cancelRef,
              className: `${ROOT}-chip`,
              style: S.dialogSecondary,
              onClick: onCancel,
            }, copy.cacheCancel),
            h('button', {
              type: 'button',
              className: `${ROOT}-chip`,
              style: S.dialogPrimary,
              onClick: onApply,
            }, copy.cacheApply)))), document.body)
    }

    /**
     * The dock entry that keeps unanswered questions visible.
     *
     * The composer seat holds ONE request at a time, so a second question — or
     * the same one after its countdown ended — never gets a card of its own; it
     * is reachable only through the `userQuestions` projection. This row makes
     * that state visible and reversible.
     *
     * Only `continued` rows count: an `open` row is the card currently on
     * screen, and counting it would claim the agent had moved on while the user
     * is looking at the question.
     */
    function makeDock(locale, resolvePanels) {
      return function UnansweredDock(props) {
        const activeLocale = useLocaleId(locale)
        const copy = useMemo(() => copyFor(activeLocale), [activeLocale])
        const sessionId = props.sessionId === undefined ? undefined : String(props.sessionId)
        const active = props.useProjection('userQuestions', view => view?.active ?? EMPTY_ACTIVE)
        const [open, setOpen] = useState(false)
        const [note, setNote] = useState('')

        const waiting = useMemo(
          () => active.filter(row => row.state === 'continued'),
          [active],
        )

        // Every hook above runs unconditionally; only the output is conditional.
        if (sessionId === undefined || waiting.length === 0) return null

        const reveal = callId => {
          const panels = resolvePanels()
          const shown = panels?.reveal?.(sessionId, callId) === true
          setNote(shown ? copy.reopened : copy.reopenUnavailable)
          if (shown) setOpen(false)
        }

        return h('div', { style: S.dock },
          h('button', {
            type: 'button',
            className: `${ROOT}-dock`,
            'aria-expanded': open,
            title: copy.unansweredHint,
            style: S.dockButton,
            onClick: () => { setOpen(value => !value); setNote('') },
          },
            h('span', { style: S.dockDot, 'aria-hidden': true }),
            h('span', null, copy.unanswered(waiting.length)),
            h('span', { 'aria-hidden': true, style: { fontSize: 9 } }, open ? '▴' : '▾')),

          open
            ? h('div', { style: S.dockList }, waiting.map((row, index) => {
              const first = row.questions?.[0]
              const label = first?.header ?? first?.question ?? String(row.callId)
              return h('button', {
                key: String(row.callId),
                type: 'button',
                className: `${ROOT}-item`,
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
        // The question-card capability is optional and may be provided after
        // this plugin applies, so it is resolved at each click rather than
        // captured once — a cached miss would report the wrong cause.
        const Dock = makeDock(ctx.locale, () => ctx.get('userQuestionPanels'))
        // One stylesheet for all surfaces: the hover and focus rules that inline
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
        // Session that the composer seat is not currently showing.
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
