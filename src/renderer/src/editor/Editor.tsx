import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { EditorContent, useEditor, useEditorState } from '@tiptap/react'
import type { Editor as TipTapEditor } from '@tiptap/core'
import type { ReviewSummary } from '../../../shared/reviews'
import { cleanIpcMessage } from '../../../shared/ipcError'
import { Grammar } from '../grammar/grammarExtension'
import { GrammarPopover } from '../grammar/GrammarPopover'
import { ReviewEndedNotice } from '../review/ReviewEndedNotice'
import { ReviewPane } from '../review/ReviewPane'
import { Autosave } from './autosave'
import { createExtensions } from './extensions'
import { loadIntoEditor, serializeEditor, type OpenDoc } from './markdown'
import { flushAll, orphan, registerLive, settleOrphan } from './saveRegistry'
import { Toolbar } from './Toolbar'
import { countWords } from './wordCount'
import './editor.css'

const DEBOUNCE_MS = 800

function visibleWords(editor: TipTapEditor): number {
  // Atoms (hints, raw HTML) are leaves; their text is not prose.
  const text = editor.state.doc.textBetween(0, editor.state.doc.content.size, ' ', (node) =>
    node.type.name === 'hardBreak' ? ' ' : ''
  )
  return countWords(text)
}

interface EditorProps {
  /** The project this file belongs to; every save is checked against it. */
  root: string
  relPath: string
  /** Whether this file is protected from AI edits (shows the protected banner). */
  isProtected: boolean
  /** A change reloads the file from disk, unless it has unsaved edits. */
  reloadToken?: number
  /** This file's waiting AI changes; while set, the file shows the review and can't be typed in. */
  review?: ReviewSummary | null
  /** The last Accept on this file can be undone. */
  undoable?: boolean
  /** Why this file's last review ended without being decided; shown above the text. */
  reviewEnded?: string | null
  /** The writer dismissed that notice, or typed. */
  onReviewEndedDismiss?(): void
}

export function Editor({
  root,
  relPath,
  isProtected,
  reloadToken,
  review = null,
  undoable = false,
  reviewEnded = null,
  onReviewEndedDismiss
}: EditorProps): React.JSX.Element {
  // A fresh instance per file keeps load, autosave and flush scoped to one path.
  return (
    <FileEditor
      key={`${root}\0${relPath}`}
      root={root}
      relPath={relPath}
      isProtected={isProtected}
      reloadToken={reloadToken}
      review={review}
      undoable={undoable}
      reviewEnded={reviewEnded}
      onReviewEndedDismiss={onReviewEndedDismiss}
    />
  )
}

function FileEditor({
  root,
  relPath,
  isProtected,
  reloadToken,
  review = null,
  undoable = false,
  reviewEnded = null,
  onReviewEndedDismiss
}: EditorProps): React.JSX.Element {
  const extensions = useMemo(
    () => [
      ...createExtensions(),
      Grammar.configure({ lint: (t) => window.canonball.lintGrammar(t), delayMs: 500 })
    ],
    []
  )
  const [loaded, setLoaded] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [failed, setFailed] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const autosave = useRef<Autosave | null>(null)
  const doc = useRef<OpenDoc>({ frontMatter: null })
  const mtime = useRef(0)
  // Read by the editor's callbacks: while a review waits, nothing is typed or saved.
  const reviewing = useRef(review !== null)
  // The writer's typing was flushed (or the flush failed) since this review arrived.
  const [flushed, setFlushed] = useState(false)
  const [seenInReview, setSeenInReview] = useState(review !== null)
  if ((review !== null) !== seenInReview) {
    setSeenInReview(review !== null)
    setFlushed(false)
  }
  const [undoTyped, setUndoTyped] = useState(false)
  const [undoBusy, setUndoBusy] = useState(false)
  const [undoError, setUndoError] = useState<string | null>(null)
  const [seenUndoable, setSeenUndoable] = useState(undoable)
  if (undoable !== seenUndoable) {
    // A fresh Accept brings the line back.
    setSeenUndoable(undoable)
    if (undoable) {
      setUndoTyped(false)
      setUndoError(null)
    }
  }

  // Read by onUpdate, which the editor keeps from its first render. Typing dismisses the notice.
  const dismissEnded = useRef<(() => void) | undefined>(undefined)
  useEffect(() => {
    dismissEnded.current = reviewEnded !== null ? onReviewEndedDismiss : undefined
  })

  const makeAutosave = (initial: string): Autosave =>
    new Autosave({
      delayMs: DEBOUNCE_MS,
      initial,
      onDirtyChange: setDirty,
      onErrorChange: setFailed,
      save: async (content) => {
        const saved = await window.canonball.writeDoc(root, relPath, content)
        mtime.current = saved.mtimeMs
      }
    })

  const editor = useEditor({
    extensions,
    editable: false,
    immediatelyRender: false,
    editorProps: {
      attributes: { spellcheck: 'true', autocorrect: 'off', autocapitalize: 'off' }
    },
    onUpdate: ({ editor: e }) => {
      if (reviewing.current) return
      setUndoTyped(true)
      dismissEnded.current?.()
      autosave.current?.change(serializeEditor(e, doc.current))
    }
  })

  useEffect(() => {
    if (!editor) return
    let cancelled = false
    settleOrphan(root, relPath)
      .then(async (adopted) => ({ adopted, file: await window.canonball.readDoc(relPath) }))
      .then(({ adopted, file }) => {
        if (cancelled || editor.isDestroyed) return
        mtime.current = file.mtimeMs
        if (adopted === null) {
          doc.current = loadIntoEditor(editor, file.content)
          // Baseline is the serialized form, so edit-then-undo never rewrites a
          // file whose round trip normalizes.
          autosave.current = makeAutosave(serializeEditor(editor, doc.current))
        } else {
          // A previous editor of this file could not save; keep its text and
          // keep it dirty so this editor writes it.
          doc.current = loadIntoEditor(editor, adopted)
          autosave.current = makeAutosave(file.content)
          autosave.current.change(adopted)
        }
        editor.setEditable(!reviewing.current, false)
        setLoaded(true)
      })
      .catch((e: unknown) => {
        if (!cancelled) setLoadError(e instanceof Error ? e.message : String(e))
      })
    window.canonball.onFlushRequest(() => flushAll(autosave.current))
    const unregister = registerLive(() => autosave.current)
    return () => {
      cancelled = true
      unregister()
      if (autosave.current) orphan(root, relPath, autosave.current)
    }
    // makeAutosave closes over root and relPath only, which are fixed for this instance
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor, relPath])

  /** Picks up a change made on disk (another app, an accepted AI edit) unless the writer has unsaved edits. */
  const reloadFromDisk = (): Promise<void> => {
    if (!editor || !loaded || autosave.current?.dirty) return Promise.resolve()
    return window.canonball
      .readDoc(relPath)
      .then((file) => {
        if (editor.isDestroyed || autosave.current?.dirty) return
        if (file.mtimeMs === mtime.current) return
        doc.current = loadIntoEditor(editor, file.content)
        mtime.current = file.mtimeMs
        autosave.current = makeAutosave(serializeEditor(editor, doc.current))
      })
      .catch(() => {
        // transient read failure: keep what is on screen, try again next time
      })
  }
  const reloadRef = useRef(reloadFromDisk)
  useEffect(() => {
    reloadRef.current = reloadFromDisk
  })

  useEffect(() => {
    const onFocus = (): void => void reloadRef.current()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [])

  // The token this file was opened with is already reflected by its first load.
  const seenToken = useRef(reloadToken)
  useEffect(() => {
    if (reloadToken === seenToken.current) return
    seenToken.current = reloadToken
    void reloadRef.current()
  }, [reloadToken])

  // Entering review: lock the editor at once, save the writer's typing, then show the review.
  // A failed save still enters review; the status line says it is retrying.
  const inReview = review !== null
  const wasInReview = useRef(inReview)
  // A layout effect, so no keystroke lands between the review arriving and the lock.
  useLayoutEffect(() => {
    reviewing.current = inReview
    const left = wasInReview.current && !inReview
    wasInReview.current = inReview
    // Before the first load the editor is not editable yet; the load reads `reviewing`.
    const ready = editor && !editor.isDestroyed && autosave.current !== null
    if (!inReview) {
      if (ready && left) {
        // The decisions may have rewritten the file. Typing on the old text would save it
        // over the accepted change, so the editor opens up only once the reload is done.
        void reloadRef.current().finally(() => {
          if (!editor.isDestroyed && !reviewing.current) editor.setEditable(true, false)
        })
      }
      return
    }
    if (ready) editor.setEditable(false, false)
    let cancelled = false
    const pending = autosave.current?.flush() ?? Promise.resolve()
    pending
      .catch(() => {
        // the status line shows "not saved — retrying"
      })
      .then(() => {
        if (!cancelled) setFlushed(true)
      })
    return () => {
      cancelled = true
    }
    // Runs on entering and leaving review only; the editor is read when that happens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inReview])

  const undo = (): void => {
    if (undoBusy) return
    setUndoBusy(true)
    setUndoError(null)
    window.canonball
      .undoAccept(root, relPath)
      .catch((e: unknown) =>
        setUndoError(cleanIpcMessage(e instanceof Error ? e.message : String(e)))
      )
      .finally(() => setUndoBusy(false))
  }
  const showUndo = undoable && !undoTyped

  const words =
    useEditorState({
      editor,
      selector: ({ editor: e }) => (e ? visibleWords(e) : 0)
    }) ?? 0

  return (
    <div className="cb-editor">
      {editor && !inReview && <Toolbar editor={editor} isProtected={isProtected} />}
      {showUndo && (
        <div className="cb-undo-line">
          <span>Changes accepted</span>
          <span aria-hidden="true"> · </span>
          <button type="button" className="cb-undo-button" disabled={undoBusy} onClick={undo}>
            Undo
          </button>
          {undoError && (
            <span role="alert" className="cb-undo-error">
              {undoError}
            </span>
          )}
        </div>
      )}
      {reviewEnded !== null && !inReview && (
        <ReviewEndedNotice error={reviewEnded} onDismiss={() => onReviewEndedDismiss?.()} />
      )}
      {loadError ? (
        <p role="alert" className="cb-load-error">
          Couldn&apos;t open this file: {loadError}
        </p>
      ) : (
        <>
          {/* Kept mounted while a review shows, so the writer's document survives it. */}
          <div className="cb-page-scroll" hidden={inReview}>
            <EditorContent editor={editor} className="cb-page" />
            {editor && !inReview && <GrammarPopover editor={editor} />}
          </div>
          {review && flushed && (
            <ReviewPane
              key={`${root}\0${relPath}`}
              root={root}
              relPath={relPath}
              version={review.version}
            />
          )}
        </>
      )}
      <div className="cb-status">
        <span>{relPath}</span>
        <span>{words === 1 ? '1 word' : `${words} words`}</span>
        <span className={failed ? 'cb-status-failed' : undefined}>
          {failed ? 'not saved — retrying' : dirty ? 'saving…' : 'saved'}
        </span>
      </div>
    </div>
  )
}
