import { useEffect, useRef, useState } from 'react'
import type { ChatSummary } from '../../../shared/ai'
import type { ReviewState } from '../../../shared/reviews'
import { TrashCan } from '../icons'
import { hasWaitingFor, message } from './chatPanelState'

interface Props {
  summaries: readonly ChatSummary[]
  reviewState: ReviewState
  /** Open the chat as a tab, or switch to its tab. */
  onOpen(id: string): void
  /** Resolves once the chat is gone; a rejection is shown on its row. */
  onDelete(id: string): Promise<void>
}

const CONFIRM = 'Delete this chat?'
const CONFIRM_WAITING = 'Delete this chat? Its changes waiting for review will be rejected.'

/** Every chat in the project, newest first, with a title search and delete. */
export function History({ summaries, reviewState, onOpen, onDelete }: Props): React.JSX.Element {
  const [query, setQuery] = useState('')
  const [confirming, setConfirming] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<string | null>(null)
  const [error, setError] = useState<{ id: string; text: string } | null>(null)
  const search = useRef<HTMLInputElement>(null)
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    search.current?.focus()
    return () => {
      alive.current = false
    }
  }, [])

  const needle = query.trim().toLocaleLowerCase()
  const shown = summaries
    .filter((s) => needle === '' || s.title.toLocaleLowerCase().includes(needle))
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0))

  const confirmDelete = (id: string): void => {
    if (deleting) return
    setDeleting(id)
    setError(null)
    onDelete(id)
      .then(() => {
        if (alive.current) setConfirming(null)
      })
      .catch((e) => {
        if (alive.current) setError({ id, text: message(e) })
      })
      .finally(() => {
        if (alive.current) setDeleting(null)
      })
  }

  return (
    <div className="cb-history">
      <input
        ref={search}
        type="search"
        className="cb-history-search"
        aria-label="Search chats"
        placeholder="Search chats"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      <ul className="cb-history-list" aria-label="Chat history">
        {shown.map((s) => (
          <li key={s.id} className="cb-history-row">
            <div className="cb-history-main">
              <button
                type="button"
                className="cb-history-open"
                title={s.title}
                onClick={() => onOpen(s.id)}
              >
                {s.title}
              </button>
              <button
                type="button"
                className="cb-history-delete"
                aria-label={`Delete ${s.title}`}
                title="Delete"
                disabled={deleting !== null}
                onClick={() => {
                  setError(null)
                  setConfirming(s.id)
                }}
              >
                <TrashCan size={13} />
              </button>
            </div>
            {confirming === s.id && (
              <div className="cb-history-confirm">
                <span>{hasWaitingFor(reviewState, s.id) ? CONFIRM_WAITING : CONFIRM}</span>
                <span className="cb-history-confirm-actions">
                  <button
                    type="button"
                    disabled={deleting !== null}
                    onClick={() => confirmDelete(s.id)}
                  >
                    Delete
                  </button>
                  <button
                    type="button"
                    disabled={deleting !== null}
                    onClick={() => setConfirming(null)}
                  >
                    Cancel
                  </button>
                </span>
              </div>
            )}
            {error?.id === s.id && (
              <p role="alert" className="cb-history-error">
                {error.text}
              </p>
            )}
          </li>
        ))}
      </ul>
      {shown.length === 0 && (
        <p className="cb-history-empty">
          {summaries.length === 0 ? 'No chats yet.' : 'No chats found.'}
        </p>
      )}
    </div>
  )
}
