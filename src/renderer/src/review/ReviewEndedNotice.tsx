import './review.css'

/** Why a review of this file ended without being decided, shown above the text. */
export function ReviewEndedNotice(props: { error: string; onDismiss(): void }): React.JSX.Element {
  return (
    <div role="alert" className="cb-review-ended">
      <span>{props.error}</span>
      <button type="button" className="cb-review-ended-dismiss" onClick={props.onDismiss}>
        Dismiss
      </button>
    </div>
  )
}
