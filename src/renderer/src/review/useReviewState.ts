import { useEffect, useState } from 'react'
import type { ReviewState } from '../../../shared/reviews'

const EMPTY: ReviewState = { reviews: [], undoable: [] }

/** The project's reviews, refetched on every review event. */
export function useReviewState(root: string): ReviewState {
  const [loaded, setLoaded] = useState<{ root: string; state: ReviewState } | null>(null)
  useEffect(() => {
    // No project open yet.
    if (!root) return
    let alive = true
    let latest = 0
    const load = (): void => {
      const mine = ++latest
      void window.canonball.getReviewState(root).then(
        (s) => {
          if (alive && mine === latest) setLoaded({ root, state: s })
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
  return loaded?.root === root ? loaded.state : EMPTY
}
