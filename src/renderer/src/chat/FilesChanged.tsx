import {
  NO_LONGER_AVAILABLE,
  STATUS_LABEL,
  displayPath,
  type FileChange
} from '../../../shared/changes'
import type { ReviewState } from '../../../shared/reviews'

interface Props {
  changes: FileChange[]
  chatId: string
  reviewState: ReviewState
  onReview(relPath: string): void
  onUndo(relPath: string): void
  /** Paths whose Undo is in flight; their button is disabled. */
  undoing?: ReadonlySet<string>
}

const NONE: ReadonlySet<string> = new Set()

/** The files one AI reply changed, each with what the writer can do about it now. */
export function FilesChanged({
  changes,
  chatId,
  reviewState,
  onReview,
  onUndo,
  undoing = NONE
}: Props): React.JSX.Element {
  const waitingFor = (relPath: string): number =>
    reviewState.reviews.find((r) => r.relPath === relPath)?.waitingByChat[chatId] ?? 0
  const waiting = changes
    .filter((c) => c.status === 'pending')
    .reduce((n, c) => n + waitingFor(c.relPath), 0)
  const count = changes.length
  // Undo puts back the last Accept at this path, so only that review's rows offer it.
  const canUndo = (c: FileChange): boolean =>
    reviewState.undoable.some(
      (u) => u.relPath === c.relPath && (c.reviewId === undefined || u.reviewId === c.reviewId)
    )

  const action = (c: FileChange): React.ReactNode => {
    switch (c.status) {
      case 'pending':
        return waitingFor(c.relPath) > 0 ? (
          <button type="button" className="cb-changed-link" onClick={() => onReview(c.relPath)}>
            Review
          </button>
        ) : (
          <span className="cb-changed-status">{NO_LONGER_AVAILABLE}</span>
        )
      case 'accepted':
      case 'partly-accepted':
        return (
          <>
            <span className="cb-changed-status">{STATUS_LABEL[c.status]}</span>
            {canUndo(c) && (
              <button
                type="button"
                className="cb-changed-link"
                disabled={undoing.has(c.relPath)}
                onClick={() => onUndo(c.relPath)}
              >
                Undo
              </button>
            )}
          </>
        )
      case 'failed':
        return (
          <span role="alert" className="cb-changed-error">
            {c.error || STATUS_LABEL.failed}
          </span>
        )
      default:
        return <span className="cb-changed-status">{STATUS_LABEL[c.status]}</span>
    }
  }

  return (
    <div className="cb-changed" role="group" aria-label="Files changed">
      <div className="cb-changed-row cb-changed-head">
        <strong>{count === 1 ? '1 file changed' : `${count} files changed`}</strong>
        {waiting > 0 && <span>{waiting} waiting</span>}
      </div>
      <ul className="cb-changed-list">
        {changes.map((c) => (
          <li key={c.relPath} className="cb-changed-row">
            <span className="cb-changed-path">{displayPath(c.relPath)}</span>
            <span className="cb-changed-actions">{action(c)}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}
