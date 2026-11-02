import { useEffect, useState } from 'react'
import type { ReviewState } from '../../../shared/reviews'

const EMPTY: ReviewState = { reviews: [], undoable: [] }

/** The project's reviews, refetched on every review event. */
export function useReviewState(root: string): ReviewState {
  const [state, setState] = useState<ReviewState>(EMPTY)
  useEffect(() => {
    let alive = true
    const load = (): void => {
      void window.canonball.getReviewState(root).then(
        (s) => {
          if (alive) setState(s)
        },
        () => {}
      )
    }
    load()
    const off = window.canonball.onReviewEvent(load)
    return () => {
      alive = false
      off()
    }
  }, [root])
  return state
}
