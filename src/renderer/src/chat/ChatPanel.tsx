import { useCallback, useEffect, useRef, useState } from 'react'
import type { AiStatus, ChatSummary, ModelList } from '../../../shared/ai'
import type { ChatTabs, ReviewState } from '../../../shared/reviews'
import { ChatHeader } from './ChatHeader'
import { hasConnection, hasWaitingFor, message, parseChoice, tabElementId } from './chatPanelState'
import { ChatTab, type ChatTabHandle, type ChatTabProps } from './ChatTab'
import { ClosePrompt } from './ClosePrompt'
import { History } from './History'
import { TabBar } from './TabBar'
import './chat.css'

interface Props {
  root: string
  /** Bumped when an AI connection changes; models are fetched again. */
  aiVersion: number
  /** The project's waiting reviews. */
  reviewState: ReviewState
  onOpenSettings(): void
  /** Open a file with changes waiting in the editor. */
  onOpenReview(relPath: string): void
}

interface Tab {
  tabId: string
  /** null until the chat's first save. */
  chatId: string | null
  title: string
  busy: boolean
  /** Open the session form when the tab mounts. */
  startSession: boolean
  /**
   * Off the tab bar, still mounted (hidden) until its reply has stopped and its saves
   * have finished.
   */
  closing: boolean
}

interface Tabs {
  tabs: Tab[]
  activeTabId: string | null
}

const NEW_TITLE = 'New chat'

let nextTab = 0
const makeTab = (chatId: string | null, title = NEW_TITLE, startSession = false): Tab => ({
  tabId: `t${++nextTab}`,
  chatId,
  title,
  busy: false,
  startSession,
  closing: false
})

const panelId = (tabId: string): string => `cb-chat-panel-${tabId}`

const open = (s: Tabs): Tab[] => s.tabs.filter((t) => !t.closing)

/**
 * Takes a tab off the bar: the tab to its right becomes active, or the one to its left.
 * `keep` leaves it mounted (closing) rather than unmounting it. The panel always has a tab.
 */
function takeOff(s: Tabs, tabId: string, keep: boolean): Tabs {
  const shown = open(s)
  const index = shown.findIndex((t) => t.tabId === tabId)
  if (index < 0) return s
  const rest = shown.filter((t) => t.tabId !== tabId)
  let tabs = keep
    ? s.tabs.map((t) => (t.tabId === tabId ? { ...t, closing: true } : t))
    : s.tabs.filter((t) => t.tabId !== tabId)
  let activeTabId = s.activeTabId
  if (activeTabId === tabId) activeTabId = (rest[index] ?? rest[index - 1])?.tabId ?? null
  if (rest.length === 0) {
    const empty = makeTab(null)
    tabs = [...tabs, empty]
    activeTabId = empty.tabId
  }
  return { tabs, activeTabId }
}

const unmount = (s: Tabs, tabId: string): Tabs => ({
  ...s,
  tabs: s.tabs.filter((t) => t.tabId !== tabId)
})

/** What is remembered: saved chats only, in tab order. */
function remembered(s: Tabs): ChatTabs {
  const shown = open(s)
  const active = shown.find((t) => t.tabId === s.activeTabId)
  return {
    open: shown.flatMap((t) => (t.chatId ? [t.chatId] : [])),
    active: active?.chatId ?? null
  }
}

const sameTabs = (a: ChatTabs, b: ChatTabs): boolean =>
  a.active === b.active &&
  a.open.length === b.open.length &&
  a.open.every((id, i) => id === b.open[i])

/** The remembered tabs that still have a chat; otherwise the newest chat, or one empty tab. */
function opening(list: ChatSummary[], saved: ChatTabs): Tabs {
  const byId = new Map(list.map((s) => [s.id, s]))
  const ids = [...new Set(saved.open)].filter((id) => byId.has(id))
  if (ids.length === 0) {
    const tab = list[0] ? makeTab(list[0].id, list[0].title) : makeTab(null)
    return { tabs: [tab], activeTabId: tab.tabId }
  }
  const tabs = ids.map((id) => makeTab(id, byId.get(id)!.title))
  const active = tabs.find((t) => t.chatId === saved.active) ?? tabs[0]
  return { tabs, activeTabId: active.tabId }
}

/** A ChatTab whose handle is registered under its tab id, with one ref callback for its life. */
function RegisteredTab({
  tabId,
  register,
  ...props
}: ChatTabProps & {
  tabId: string
  register(tabId: string, h: ChatTabHandle | null): void
}): React.JSX.Element {
  const ref = useCallback((h: ChatTabHandle | null) => register(tabId, h), [register, tabId])
  return <ChatTab ref={ref} {...props} />
}

/** The chat panel: tab bar, controls, history and one ChatTab per open chat. */
export function ChatPanel({
  root,
  aiVersion,
  reviewState,
  onOpenSettings,
  onOpenReview
}: Props): React.JSX.Element {
  const [status, setStatus] = useState<AiStatus | null>(null)
  const [models, setModels] = useState<ModelList | null>(null)
  const [summaries, setSummaries] = useState<ChatSummary[]>([])
  const [state, setState] = useState<Tabs | null>(null)
  const [historyOpen, setHistoryOpen] = useState(false)
  /** The tab whose close is waiting on the writer's answer. */
  const [prompt, setPrompt] = useState<{ tabId: string; busy: boolean } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const handles = useRef(new Map<string, ChatTabHandle>())
  /** Closing tabs' settles, by chat id: History waits on them so a late save can't win. */
  const settling = useRef(new Map<string, Promise<void>>())
  /** Chats deleted from History; a save reported for one of them is ignored. */
  const deleted = useRef(new Set<string>())
  const stateRef = useRef(state)
  const reviewRef = useRef(reviewState)
  const summariesRef = useRef(summaries)
  /** The tabs last read from or written to the app settings. */
  const stored = useRef<ChatTabs | null>(null)
  const alive = useRef(true)

  useEffect(() => {
    stateRef.current = state
    reviewRef.current = reviewState
    summariesRef.current = summaries
  })

  const addError = (text: string): void => {
    if (alive.current) setError((prev) => (prev && prev !== text ? `${prev} ${text}` : text))
  }

  const change = (fn: (s: Tabs) => Tabs): void => {
    setState((s) => (s ? fn(s) : s))
  }

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  // Chats and remembered tabs, once: the panel is keyed by project root.
  useEffect(() => {
    let cancelled = false
    const none: ChatTabs = { open: [], active: null }
    const saved = window.canonball.getChatTabs(root).catch(() => none)
    window.canonball
      .listChats()
      .then(async (list) => {
        const tabs = await saved
        if (cancelled) return
        stored.current = tabs
        setSummaries(list)
        setState(opening(list, tabs))
      })
      .catch((e) => {
        if (cancelled) return
        addError(message(e))
        stored.current = none
        setState(opening([], none))
      })
    return () => {
      cancelled = true
    }
  }, [root])

  // Remember the open tabs whenever the saved chats or the active one change.
  const toRemember = state ? remembered(state) : null
  const rememberKey = toRemember ? JSON.stringify(toRemember) : null
  useEffect(() => {
    if (!toRemember || !stored.current || sameTabs(toRemember, stored.current)) return
    stored.current = toRemember
    window.canonball.setChatTabs(root, toRemember).catch((e) => addError(message(e)))
    // rememberKey stands for toRemember's contents.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rememberKey])

  // Connections and models, again whenever a connection changes.
  useEffect(() => {
    let cancelled = false
    window.canonball
      .getAiStatus()
      .then((s) => {
        if (!cancelled) setStatus(s)
      })
      .catch((e) => {
        if (!cancelled) addError(message(e))
      })
    window.canonball
      .listModels()
      .then((list) => {
        if (!cancelled) setModels(list)
      })
      .catch((e) => {
        if (!cancelled) addError(message(e))
      })
    return () => {
      cancelled = true
    }
  }, [aiVersion])

  const chosen = status?.model ?? null
  const connected = status ? hasConnection(status) : true

  const chooseModel = (value: string): void => {
    const choice = parseChoice(value)
    if (!choice) return
    setError(null)
    window.canonball
      .setModel(choice)
      .then((s) => {
        if (alive.current) setStatus(s)
      })
      .catch((e) => addError(message(e)))
  }

  const addTab = (tab: Tab): void => {
    change((s) => ({ tabs: [...s.tabs, tab], activeTabId: tab.tabId }))
  }

  const select = (tabId: string): void => {
    change((s) => ({ ...s, activeTabId: tabId }))
  }

  /** Takes the tab off the bar, then unmounts it once its reply has stopped and its saves are done. */
  const removeTab = async (tabId: string): Promise<void> => {
    const handle = handles.current.get(tabId)
    change((s) => takeOff(s, tabId, handle !== undefined))
    if (!handle) return
    const chatId = handle.chatId()
    const settled = handle.settle()
    const done = settled.catch(() => {})
    if (chatId) settling.current.set(chatId, done)
    try {
      await settled
    } finally {
      if (chatId && settling.current.get(chatId) === done) settling.current.delete(chatId)
      if (alive.current) change((s) => unmount(s, tabId))
    }
  }

  /** Resolves once no closing tab is still saving this chat. */
  const settled = async (chatId: string): Promise<void> => {
    let pending: Promise<void> | undefined
    while ((pending = settling.current.get(chatId))) await pending
  }

  /** Stable, so each tab's ref callback stays the same for the tab's whole life. */
  const register = useCallback((tabId: string, h: ChatTabHandle | null): void => {
    if (h) handles.current.set(tabId, h)
    else handles.current.delete(tabId)
  }, [])

  const closeTab = (tabId: string): void => {
    if (handles.current.get(tabId)?.hasWaiting()) {
      // The prompt is about the tab on screen.
      select(tabId)
      setPrompt({ tabId, busy: false })
      return
    }
    void removeTab(tabId)
  }

  const keepWaiting = (): void => {
    if (!prompt) return
    setPrompt(null)
    void removeTab(prompt.tabId)
  }

  const rejectAndClose = (): void => {
    if (!prompt || prompt.busy) return
    const { tabId } = prompt
    const handle = handles.current.get(tabId)
    const chatId = handle?.chatId() ?? null
    setPrompt({ tabId, busy: true })
    void (async () => {
      try {
        // A reply still streaming could suggest more changes after the reject, so stop it first.
        if (handle) await handle.settle()
        if (chatId) await window.canonball.rejectChatChanges(root, chatId)
      } catch (e) {
        addError(message(e))
        if (alive.current) setPrompt(null)
        return
      }
      if (alive.current) setPrompt(null)
      await removeTab(tabId)
    })()
  }

  /** The open tab showing this chat, if any. */
  const tabFor = (chatId: string): Tab | undefined =>
    stateRef.current
      ? open(stateRef.current).find(
          (t) => t.chatId === chatId || handles.current.get(t.tabId)?.chatId() === chatId
        )
      : undefined

  /** A chat still saving in a closing tab opens once that save is done, so it loads current. */
  const openFromHistory = async (chatId: string): Promise<void> => {
    setHistoryOpen(false)
    await settled(chatId)
    if (!alive.current || deleted.current.has(chatId)) return
    const tab = tabFor(chatId)
    if (tab) {
      select(tab.tabId)
      return
    }
    const title = summariesRef.current.find((s) => s.id === chatId)?.title ?? NEW_TITLE
    addTab(makeTab(chatId, title))
  }

  /**
   * The open tab's saves finish before its file goes, so a late save can't bring the chat
   * back; its waiting changes are rejected first.
   */
  const deleteFromHistory = async (chatId: string): Promise<void> => {
    const tab = tabFor(chatId)
    if (tab) {
      if (prompt?.tabId === tab.tabId) setPrompt(null)
      await removeTab(tab.tabId)
    }
    // A tab closed just before may still be saving this chat.
    await settled(chatId)
    if (hasWaitingFor(reviewRef.current, chatId)) {
      await window.canonball.rejectChatChanges(root, chatId)
    }
    await window.canonball.deleteChat(root, chatId)
    deleted.current.add(chatId)
    if (alive.current) setSummaries((list) => list.filter((s) => s.id !== chatId))
  }

  const savedIn = (tabId: string, summary: ChatSummary): void => {
    if (deleted.current.has(summary.id)) return
    change((s) => ({
      ...s,
      tabs: s.tabs.map((t) =>
        t.tabId === tabId ? { ...t, chatId: summary.id, title: summary.title } : t
      )
    }))
    setSummaries((list) => [summary, ...list.filter((s) => s.id !== summary.id)])
  }

  const busyIn = (tabId: string, busy: boolean): void => {
    change((s) => ({
      ...s,
      tabs: s.tabs.map((t) => (t.tabId === tabId && t.busy !== busy ? { ...t, busy } : t))
    }))
  }

  const tabs = state?.tabs ?? []
  const activeTabId = state?.activeTabId ?? null
  const promptTab = prompt ? tabs.find((t) => t.tabId === prompt.tabId && !t.closing) : undefined

  return (
    <div className="cb-chat">
      {state && (
        <TabBar
          tabs={open(state)}
          activeTabId={activeTabId}
          panelId={panelId}
          onSelect={select}
          onClose={closeTab}
          onNew={() => addTab(makeTab(null))}
        />
      )}
      <ChatHeader
        status={status}
        models={models}
        canStartSession={chosen !== null && state !== null}
        historyOpen={historyOpen}
        onChooseModel={chooseModel}
        onStartSession={() => addTab(makeTab(null, NEW_TITLE, true))}
        onToggleHistory={() => setHistoryOpen((o) => !o)}
        onOpenSettings={onOpenSettings}
      />
      {historyOpen && (
        <History
          summaries={summaries}
          reviewState={reviewState}
          onOpen={(id) => void openFromHistory(id)}
          onDelete={deleteFromHistory}
        />
      )}
      {prompt && promptTab && (
        <ClosePrompt
          busy={prompt.busy}
          onKeepWaiting={keepWaiting}
          onReject={rejectAndClose}
          onCancel={() => setPrompt(null)}
        />
      )}
      {error && (
        <p role="alert" className="cb-chat-error">
          {error}
        </p>
      )}
      {tabs.map((t) => {
        const active = t.tabId === activeTabId && !t.closing
        return (
          <div
            key={t.tabId}
            id={panelId(t.tabId)}
            role="tabpanel"
            aria-labelledby={tabElementId(t.tabId)}
            className="cb-chat-tabpanel"
            hidden={!active}
          >
            <RegisteredTab
              tabId={t.tabId}
              register={register}
              root={root}
              chatId={t.chatId}
              active={active}
              chosen={chosen}
              connected={connected}
              startSession={t.startSession}
              reviewState={reviewState}
              onSaved={(summary) => savedIn(t.tabId, summary)}
              onBusyChange={(busy) => busyIn(t.tabId, busy)}
              onOpenSettings={onOpenSettings}
              onOpenReview={onOpenReview}
            />
          </div>
        )
      })}
    </div>
  )
}
