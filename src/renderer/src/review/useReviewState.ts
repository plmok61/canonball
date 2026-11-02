import { useEffect, useState } from 'react'
import type { ReviewState } from '../../../shared/reviews'

const EMPTY: ReviewState = { reviews: [], undoable: [] }

/** The project's reviews, refetched on every review event. */
export function useReviewState(root: string): ReviewState {
  const [state, setState] = useState<ReviewState>(EMPTY)
  useEffect(() => {
    let alive = true
    let latest = 0
    setState(EMPTY)
    const load = (): void => {
      const mine = ++latest
      void window.canonball.getReviewState(root).then(
        (s) => {
          if (alive && mine === latest) setState(s)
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
