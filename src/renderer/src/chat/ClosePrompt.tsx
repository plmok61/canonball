import { useEffect, useId, useRef } from 'react'

interface Props {
  busy: boolean
  onKeepWaiting(): void
  onReject(): void
  onCancel(): void
}

const TEXT = 'This chat has changes waiting for review. Keep them waiting, or reject them?'

/** Asked inside the panel before closing a tab whose chat has changes waiting. */
export function ClosePrompt({ busy, onKeepWaiting, onReject, onCancel }: Props): React.JSX.Element {
  const textId = useId()
  const keep = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    keep.current?.focus()
  }, [])
  return (
    <div
      className="cb-close-prompt"
      role="alertdialog"
      aria-describedby={textId}
      aria-label="Close this chat"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !busy) onCancel()
      }}
    >
      <p id={textId}>{TEXT}</p>
      <div className="cb-close-prompt-actions">
        <button type="button" ref={keep} disabled={busy} onClick={onKeepWaiting}>
          Keep waiting
        </button>
        <button type="button" disabled={busy} onClick={onReject}>
          Reject them
        </button>
        <button type="button" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  )
}
