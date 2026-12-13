import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'
import {
  chatTitle,
  turnsForModel,
  type ChatEvent,
  type ChatMessage,
  type ChatRequest,
  type ChatSummary,
  type ChatThread,
  type ModelChoice
} from '../../../shared/ai'
import { addChange } from '../../../shared/changes'
import type { ReviewEvent, ReviewState } from '../../../shared/reviews'
import { flushAll } from '../editor/saveRegistry'
import { ChatComposer } from './ChatComposer'
import { applyChatStatus, message, newThread, type View } from './chatPanelState'
import { ChatLog } from './ChatLog'
import { FilesChanged } from './FilesChanged'
import { SessionBanner } from './SessionBanner'
import { SessionStart } from './SessionStart'
import { brainstormRequest, useSession, type SendMessage } from './useSession'

export interface ChatTabHandle {
  /** Stops the reply that is streaming, if any. */
  stop(): void
  /** True when any review still waits on this chat. */
  hasWaiting(): boolean
  /** The open thread's id (a new chat has one in memory before its first save). */
  chatId(): string | null
  /** Stops any reply and resolves once every save of this tab has finished. */
  settle(): Promise<void>
}

export interface ChatTabProps {
  root: string
  /** null: a new chat, in memory until its first save. */
  chatId: string | null
  /** Inactive tabs stay mounted and are rendered with `hidden`. */
  active: boolean
  chosen: ModelChoice | null
  connected: boolean
  /** Open the session form on mount. */
  startSession: boolean
  reviewState: ReviewState
  onSaved(summary: ChatSummary): void
  onBusyChange(busy: boolean): void
  onOpenSettings(): void
  onOpenReview(relPath: string): void
}

const NO_REPLY = 'No reply came back. Try again or pick another model.'
/** A Stop click this soon after Send is the second half of a double-click, not a request to stop. */
const STOP_GRACE_MS = 300
/** How long settle() waits for main to confirm a cancelled reply before finishing it here. */
const SETTLE_MS = 2000

const ownChangesFirst = (e: unknown): string =>
  `Couldn't save your own changes first: ${message(e)}`

/** One chat thread: its log, composer, session form, saves and file changes. */
export const ChatTab = forwardRef<ChatTabHandle, ChatTabProps>(function ChatTab(
  {
    root,
    chatId,
    active,
    chosen,
    connected,
    startSession,
    reviewState,
    onSaved,
    onBusyChange,
    onOpenSettings,
    onOpenReview
  },
  ref
) {
  const [view, setView] = useState<View>({ thread: null, saved: false })
  const [loading, setLoading] = useState(chatId !== null)
  const [streaming, setStreaming] = useState<string | null>(null)
  /** The error line; each problem once, shown together. */
  const [errors, setErrors] = useState<readonly string[]>([])
  const [input, setInput] = useState('')
  const [undoing, setUndoing] = useState<ReadonlySet<string>>(new Set())

  const alive = useRef(true)
  const viewRef = useRef(view)
  const activeRef = useRef<string | null>(null)
  /** True while a send waits for the writer's typing to save. */
  const sendingRef = useRef(false)
  const saveChain = useRef<Promise<void>>(Promise.resolve())
  const sentAt = useRef(0)
  /** Runs when the active reply finishes cleanly. */
  const onDoneRef = useRef<(() => void) | null>(null)
  /** settle() calls waiting for the active reply to finish. */
  const finishWaiters = useRef<(() => void)[]>([])
  const undoingRef = useRef(new Set<string>())
  /** The error each path's last Undo put on the error line. */
  const undoErrors = useRef(new Map<string, string>())
  const latest = useRef({ onSaved, onBusyChange, reviewState })
  useEffect(() => {
    latest.current = { onSaved, onBusyChange, reviewState }
  })

  const commit = (next: View): void => {
    viewRef.current = next
    setView(next)
  }

  const addError = (text: string): void => {
    if (alive.current) setErrors((prev) => (prev.includes(text) ? prev : [...prev, text]))
  }
  const removeError = (text: string): void => {
    if (alive.current) setErrors((prev) => prev.filter((t) => t !== text))
  }
  const clearErrors = (): void => {
    setErrors([])
  }

  /** Saves run one after another so an older copy never lands last. */
  const save = (thread: ChatThread): void => {
    saveChain.current = saveChain.current.then(async () => {
      try {
        await window.canonball.saveChat(root, thread)
        if (!alive.current) return
        if (viewRef.current.thread?.id === thread.id && !viewRef.current.saved) {
          commit({ ...viewRef.current, saved: true })
        }
        latest.current.onSaved({ id: thread.id, title: thread.title, updatedAt: thread.updatedAt })
      } catch (e) {
        addError(`Couldn't save this chat: ${message(e)}`)
      }
    })
  }

  const finish = (requestId: string, failure: string | null, stopped = false): void => {
    if (activeRef.current !== requestId) return
    activeRef.current = null
    const onDone = onDoneRef.current
    onDoneRef.current = null
    try {
      setStreaming(null)
      const { thread } = viewRef.current
      if (!thread) return
      const msgs = thread.messages
      const last = msgs[msgs.length - 1]
      const empty =
        !!last && last.role === 'assistant' && last.content === '' && !last.changes?.length
      const kept = empty ? msgs.slice(0, -1) : msgs
      const done: ChatThread = { ...thread, updatedAt: new Date().toISOString(), messages: kept }
      commit({ ...viewRef.current, thread: done })
      if (failure !== null) addError(failure)
      else if (empty && !stopped) addError(NO_REPLY)
      save(done)
      if (failure === null && !stopped && !empty) onDone?.()
    } finally {
      const waiters = finishWaiters.current
      finishWaiters.current = []
      for (const w of waiters) w()
    }
  }

  /** Cancels a reply at once. */
  const cancel = (id: string): void => {
    window.canonball.cancelChat(id).catch((e) => finish(id, message(e)))
  }

  /** Changes the streaming reply, reading the latest view so concurrent updates are kept. */
  const changeReply = (change: (reply: ChatMessage) => ChatMessage): void => {
    const { thread } = viewRef.current
    if (!thread) return
    const msgs = thread.messages.slice()
    const last = msgs[msgs.length - 1]
    if (!last || last.role !== 'assistant') return
    msgs[msgs.length - 1] = change(last)
    commit({ ...viewRef.current, thread: { ...thread, messages: msgs } })
  }

  const onEvent = (e: ChatEvent): void => {
    if (e.requestId !== activeRef.current) return
    if (e.kind === 'delta') {
      changeReply((m) => ({ ...m, content: m.content + e.text }))
    } else if (e.kind === 'change') {
      changeReply((m) => ({ ...m, changes: addChange(m.changes ?? [], e.change) }))
    } else if (e.kind === 'done') {
      finish(e.requestId, null, e.stopped)
    } else {
      finish(e.requestId, e.message)
    }
  }

  /** Main already wrote the decided status into the thread file; only the screen changes here. */
  const onReviewEvent = (e: ReviewEvent): void => {
    if (e.kind !== 'chatStatus') return
    const { thread } = viewRef.current
    if (!thread || thread.id !== e.chatId) return
    const messages = applyChatStatus(thread.messages, e.relPath, e.reviewId, e.status, e.error)
    if (messages !== thread.messages)
      commit({ ...viewRef.current, thread: { ...thread, messages } })
  }

  const handlers = useRef({ onEvent, onReviewEvent })
  useEffect(() => {
    handlers.current = { onEvent, onReviewEvent }
  })

  // Event subscriptions, cleanup on unmount.
  useEffect(() => {
    alive.current = true
    const offChat = window.canonball.onChatEvent((e) => handlers.current.onEvent(e))
    const offReview = window.canonball.onReviewEvent((e) => handlers.current.onReviewEvent(e))
    return () => {
      alive.current = false
      offChat()
      offReview()
      const id = activeRef.current
      activeRef.current = null
      if (id) void window.canonball.cancelChat(id).catch(() => {})
      const waiters = finishWaiters.current
      finishWaiters.current = []
      for (const w of waiters) w()
    }
  }, [])

  // The saved thread this tab opens with. Mount only; the tab is keyed by its chat.
  const initialChat = useRef(chatId)
  useEffect(() => {
    const id = initialChat.current
    if (id === null) return
    let cancelled = false
    window.canonball
      .loadChat(id)
      .then((t) => {
        // A new session started meanwhile wins over the thread still loading.
        if (!cancelled && viewRef.current.thread === null) commit({ thread: t, saved: true })
      })
      .catch((e) => {
        if (!cancelled) addError(message(e))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [])

  const busy = streaming !== null
  useEffect(() => {
    latest.current.onBusyChange(busy)
  }, [busy])

  const update = (thread: ChatThread): void => {
    commit({ ...viewRef.current, thread })
    save(thread)
  }

  const ready = !busy && !loading && chosen !== null
  const canSend = ready && input.trim() !== ''

  /**
   * Sends one user message. `opts.thread` replaces the open thread (a new session).
   * The writer's unsaved typing is saved first, since the AI reads project files; if that
   * fails nothing changes: no message is added or saved and nothing is sent.
   */
  const sendMessage: SendMessage = async (text, opts = {}) => {
    if (!ready || !chosen || activeRef.current || sendingRef.current || text.trim() === '') {
      return false
    }
    const model = chosen
    sendingRef.current = true
    try {
      await flushAll()
    } catch (e) {
      clearErrors()
      addError(ownChangesFirst(e))
      return false
    } finally {
      sendingRef.current = false
    }
    // The tab closed, or another reply began, while the typing was saving.
    if (!alive.current || activeRef.current) return false

    const now = new Date().toISOString()
    const base = opts.thread ?? viewRef.current.thread ?? newThread(chatTitle(text), now)
    const userMsg: ChatMessage = { role: 'user', content: text, at: now }
    const withUser: ChatThread = { ...base, updatedAt: now, messages: [...base.messages, userMsg] }
    // Turns are taken before the empty reply is added: the last turn must be the writer's.
    const turns = turnsForModel(withUser.messages)
    const reply: ChatMessage = { role: 'assistant', content: '', at: now, model }
    const requestId = crypto.randomUUID()

    clearErrors()
    const shown = { ...withUser, messages: [...withUser.messages, reply] }
    commit(opts.thread ? { thread: shown, saved: false } : { ...viewRef.current, thread: shown })
    activeRef.current = requestId
    onDoneRef.current = opts.onDone ?? null
    sentAt.current = Date.now()
    setStreaming(requestId)
    save(withUser)
    const request: ChatRequest = { requestId, chatId: withUser.id, model, messages: turns }
    if (opts.session) request.session = opts.session
    window.canonball.startChat(request).catch((e) => finish(requestId, message(e)))
    return true
  }

  const send = (): void => {
    if (!canSend) return
    const text = input
    void sendMessage(text, { session: brainstormRequest(viewRef.current.thread) }).then((sent) => {
      // Keep anything typed while the send was on its way.
      if (sent && alive.current) setInput((cur) => (cur === text ? '' : cur))
    })
  }

  const session = useSession({ viewRef, sendMessage, update, startOpen: startSession })

  const stopClicked = (): void => {
    const id = activeRef.current
    if (!id || Date.now() - sentAt.current < STOP_GRACE_MS) return
    cancel(id)
  }

  const undo = (relPath: string): void => {
    if (undoingRef.current.has(relPath)) return
    const mark = (on: boolean): void => {
      if (on) undoingRef.current.add(relPath)
      else undoingRef.current.delete(relPath)
      if (alive.current) setUndoing(new Set(undoingRef.current))
    }
    mark(true)
    // Only this undo's own earlier error goes; other problems stay on the line.
    const previous = undoErrors.current.get(relPath)
    if (previous !== undefined) removeError(previous)
    undoErrors.current.delete(relPath)
    const fail = (text: string): void => {
      undoErrors.current.set(relPath, text)
      addError(text)
    }
    void (async () => {
      try {
        try {
          await flushAll()
        } catch (e) {
          fail(ownChangesFirst(e))
          return
        }
        await window.canonball.undoAccept(root, relPath)
      } catch (e) {
        fail(message(e))
      } finally {
        mark(false)
      }
    })()
  }

  useImperativeHandle(ref, () => ({
    stop: () => {
      const id = activeRef.current
      if (id) cancel(id)
    },
    hasWaiting: () => {
      const id = viewRef.current.thread?.id ?? initialChat.current
      if (!id) return false
      return latest.current.reviewState.reviews.some((r) => (r.waitingByChat[id] ?? 0) > 0)
    },
    chatId: () => viewRef.current.thread?.id ?? initialChat.current,
    settle: async () => {
      const id = activeRef.current
      if (id) {
        const finished = new Promise<void>((r) => finishWaiters.current.push(r))
        cancel(id)
        // If main never confirms the cancel, finish the reply here rather than wait forever.
        const timer = setTimeout(() => finish(id, null, true), SETTLE_MS)
        await finished
        clearTimeout(timer)
      }
      let chain: Promise<void>
      do {
        chain = saveChain.current
        await chain
      } while (chain !== saveChain.current)
    }
  }))

  const thread = view.thread
  const messages = thread?.messages ?? []

  const renderChanges = (i: number): React.ReactNode => {
    const changes = messages[i]?.changes
    if (!thread || !changes || changes.length === 0) return null
    return (
      <FilesChanged
        changes={changes}
        chatId={thread.id}
        reviewState={reviewState}
        onReview={onOpenReview}
        onUndo={undo}
        undoing={undoing}
      />
    )
  }

  return (
    <div className="cb-chat-tab" hidden={!active}>
      {thread?.session && (
        <SessionBanner session={thread.session} canEnd={ready} onEnd={session.end} />
      )}
      <ChatLog
        messages={messages}
        busy={busy}
        connected={connected}
        onOpenSettings={onOpenSettings}
        renderChanges={renderChanges}
      />
      {errors.length > 0 && (
        <p role="alert" className="cb-chat-error">
          {errors.join(' ')}
        </p>
      )}
      {session.starting ? (
        <SessionStart canStart={ready} onStart={session.start} onCancel={session.closeStart} />
      ) : (
        <ChatComposer
          input={input}
          busy={busy}
          canSend={canSend}
          onInput={setInput}
          onSend={send}
          onStop={stopClicked}
        />
      )}
    </div>
  )
})
