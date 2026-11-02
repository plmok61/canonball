import { useEffect, useRef, useState } from 'react'
import type { AiStatus, ChatSummary, ModelList } from '../../../shared/ai'
import type { ReviewState } from '../../../shared/reviews'
import { ChatHeader } from './ChatHeader'
import { hasConnection, message, parseChoice } from './chatPanelState'
import { ChatTab, type ChatTabHandle } from './ChatTab'
import './chat.css'

interface Props {
  root: string
  /** Bumped when an AI connection changes; models are fetched again. */
  aiVersion: number
  onOpenSettings(): void
  /** The project's waiting reviews. */
  reviewState?: ReviewState
  /** Open a file with changes waiting in the editor. */
  onOpenReview?(relPath: string): void
}

const EMPTY_REVIEWS: ReviewState = { reviews: [], undoable: [] }
const noReview = (): void => {}

/** The tab on screen. A new `key` remounts it. */
interface Shown {
  key: number
  chatId: string | null
  startSession: boolean
}

/**
 * Interim panel: the header plus one ChatTab for the chosen thread.
 * (A later task turns this into the tab container.)
 */
export function ChatPanel({
  root,
  aiVersion,
  onOpenSettings,
  reviewState = EMPTY_REVIEWS,
  onOpenReview = noReview
}: Props): React.JSX.Element {
  const [status, setStatus] = useState<AiStatus | null>(null)
  const [models, setModels] = useState<ModelList | null>(null)
  const [summaries, setSummaries] = useState<ChatSummary[]>([])
  const [shown, setShown] = useState<Shown | null>(null)
  /** The saved thread the Chat picker shows; '' for a new chat. */
  const [threadValue, setThreadValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const tab = useRef<ChatTabHandle>(null)
  const alive = useRef(true)

  const addError = (text: string): void => {
    if (alive.current) setError((prev) => (prev && prev !== text ? `${prev} ${text}` : text))
  }

  const show = (chatId: string | null, startSession = false): void => {
    setShown((s) => ({ key: (s?.key ?? 0) + 1, chatId, startSession }))
    setBusy(false)
    setThreadValue(chatId ?? '')
  }

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  // Thread list; the newest thread opens. Mount only: the panel is keyed by project root.
  useEffect(() => {
    let cancelled = false
    window.canonball
      .listChats()
      .then((list) => {
        if (cancelled) return
        setSummaries(list)
        show(list[0]?.id ?? null)
      })
      .catch((e) => {
        if (cancelled) return
        addError(message(e))
        show(null)
      })
    return () => {
      cancelled = true
    }
  }, [])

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

  const chooseThread = (id: string): void => {
    if (busy) return
    setError(null)
    show(id === '' ? null : id)
  }

  /** Reopens the current thread with the session form; its saves finish first so the reload is current. */
  const startSession = (): void => {
    if (busy) return
    const current = threadValue === '' ? null : threadValue
    void (tab.current?.settle() ?? Promise.resolve()).then(() => {
      if (alive.current) show(current, true)
    })
  }

  const onSaved = (summary: ChatSummary): void => {
    setSummaries((list) => [summary, ...list.filter((s) => s.id !== summary.id)])
    setThreadValue(summary.id)
  }

  return (
    <div className="cb-chat">
      <ChatHeader
        status={status}
        models={models}
        summaries={summaries}
        threadValue={threadValue}
        busy={busy}
        canStartSession={!busy && chosen !== null}
        onChooseModel={chooseModel}
        onChooseThread={chooseThread}
        onStartSession={startSession}
        onOpenSettings={onOpenSettings}
      />
      {error && (
        <p role="alert" className="cb-chat-error">
          {error}
        </p>
      )}
      {shown && (
        <ChatTab
          key={shown.key}
          ref={tab}
          root={root}
          chatId={shown.chatId}
          active
          chosen={chosen}
          connected={connected}
          startSession={shown.startSession}
          reviewState={reviewState}
          onSaved={onSaved}
          onBusyChange={setBusy}
          onOpenSettings={onOpenSettings}
          onOpenReview={onOpenReview}
        />
      )}
    </div>
  )
}
