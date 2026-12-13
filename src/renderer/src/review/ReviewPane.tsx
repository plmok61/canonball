import { useCallback, useEffect, useRef, useState } from 'react'
import type { Editor, JSONContent } from '@tiptap/core'
import { EditorContent, useEditor } from '@tiptap/react'
import { STALE_REVIEW, type ReviewView } from '../../../shared/reviews'
import { createExtensions } from '../editor/extensions'
import { markdownToNodes } from '../editor/markdown'
import { ArrowDown, ArrowUp } from '../icons'
import { buildReviewDoc } from './reviewDoc'
import { reviewPlugin, reviewPluginKey } from './reviewPlugin'
import '../editor/editor.css'
import './review.css'

// Blank lines between blocks parse as empty paragraphs; they are spacing, not content.
function toNodes(editor: Editor, md: string): JSONContent[] {
  const nodes = markdownToNodes(editor, md)
  while (nodes.length > 0) {
    const last = nodes[nodes.length - 1]
    if (last.type !== 'paragraph' || (last.content?.length ?? 0) > 0) break
    nodes.pop()
  }
  return nodes
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

export function ReviewPane(props: {
  root: string
  relPath: string
  version: number
}): React.JSX.Element {
  const { root, relPath, version } = props
  const [review, setReview] = useState<ReviewView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const current = useRef(0)
  const busy = useRef(false)
  const [busyNow, setBusy] = useState(false)
  const scrolledFor = useRef('')
  const scroller = useRef<HTMLDivElement>(null)

  const editor = useEditor({
    extensions: createExtensions(),
    editable: false,
    immediatelyRender: false
  })

  const [tick, setTick] = useState(0)
  const reload = useCallback(() => setTick((t) => t + 1), [])

  useEffect(() => {
    let alive = true
    window.canonball.getReview(root, relPath).then(
      (view) => {
        if (!alive) return
        setError(null)
        setReview(view)
      },
      (e: unknown) => {
        if (alive) setError(errorText(e))
      }
    )
    return () => {
      alive = false
    }
  }, [root, relPath, version, tick])

  const decide = useCallback(
    async (spot: string, accept: boolean): Promise<void> => {
      if (!review || busy.current) return
      busy.current = true
      setBusy(true)
      setError(null)
      try {
        const act = accept ? window.canonball.acceptChange : window.canonball.rejectChange
        await act(root, relPath, review.version, spot)
        reload()
      } catch (e) {
        if (errorText(e).includes(STALE_REVIEW)) reload()
        else setError(errorText(e))
      } finally {
        busy.current = false
        setBusy(false)
      }
    },
    [review, root, relPath, reload]
  )
  const decideRef = useRef(decide)
  useEffect(() => {
    decideRef.current = decide
  }, [decide])

  // Lay the review out in the editor whenever it changes.
  useEffect(() => {
    if (!editor || editor.isDestroyed) return
    if (editor.state.plugins.some((p) => p.spec.key === reviewPluginKey)) {
      editor.unregisterPlugin(reviewPluginKey)
    }
    if (!review) {
      editor.commands.setContent('')
      return
    }
    const { doc, marks } = buildReviewDoc(review, (md) => toNodes(editor, md))
    editor.commands.setContent(doc)
    editor.registerPlugin(
      reviewPlugin(marks, {
        buttons: review.kind === 'edit',
        onDecide: (spot, accept) => void decideRef.current(spot, accept)
      })
    )
    // Jump to the first change when a file is first shown; later decisions keep the position.
    const key = `${root}\n${relPath}`
    if (scrolledFor.current !== key) {
      scrolledFor.current = key
      current.current = 0
      scroller.current?.querySelector('[data-spot]')?.scrollIntoView?.({ block: 'center' })
    }
  }, [editor, review, root, relPath])

  useEffect(() => {
    scroller.current
      ?.querySelectorAll<HTMLButtonElement>('.cb-review-spot-buttons button')
      .forEach((b) => (b.disabled = busyNow))
  }, [busyNow, review])

  const groups = (): string[] => {
    const ids: string[] = []
    scroller.current?.querySelectorAll('[data-spot]').forEach((el) => {
      const id = el.getAttribute('data-spot')
      if (id && !ids.includes(id)) ids.push(id)
    })
    return ids
  }

  const go = (step: number): void => {
    const ids = groups()
    if (ids.length === 0) return
    const next = Math.min(ids.length - 1, Math.max(0, current.current + step))
    current.current = next
    const el = scroller.current?.querySelector(`[data-spot="${ids[next]}"]`)
    el?.scrollIntoView?.({ block: 'center' })
    const accept = scroller.current?.querySelector<HTMLButtonElement>(
      `button[aria-label="Accept change ${next + 1}"]`
    )
    accept?.focus()
  }

  const count = review?.spots.length ?? 0
  const isCreate = review?.kind === 'create'
  const title = isCreate
    ? 'AI suggested this new file'
    : `AI suggested ${count} ${count === 1 ? 'change' : 'changes'} to this file`

  return (
    <div className="cb-review">
      {review && (
        <div className="cb-review-bar">
          <span className="cb-review-title">{title}</span>
          {!isCreate && (
            <>
              <button
                type="button"
                className="cb-review-icon"
                aria-label="Previous change"
                onClick={() => go(-1)}
              >
                <ArrowUp />
              </button>
              <button
                type="button"
                className="cb-review-icon"
                aria-label="Next change"
                onClick={() => go(1)}
              >
                <ArrowDown />
              </button>
            </>
          )}
          <span className="cb-review-grow" />
          <button type="button" disabled={busyNow} onClick={() => void decide('all', false)}>
            {isCreate ? 'Reject' : 'Reject all'}
          </button>
          <button
            type="button"
            className="cb-review-primary"
            disabled={busyNow}
            onClick={() => void decide('all', true)}
          >
            {isCreate ? 'Accept' : 'Accept all'}
          </button>
        </div>
      )}
      {error && (
        <p role="alert" className="cb-review-error">
          {error}
        </p>
      )}
      <div className="cb-review-scroll" ref={scroller}>
        <div className="cb-editor">
          <EditorContent editor={editor} />
        </div>
      </div>
    </div>
  )
}
