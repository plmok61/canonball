import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ProjectInfo, ProjectProtection, TreeNode } from '../../shared/types'
import { ChatPanel } from './chat/ChatPanel'
import { Editor } from './editor/Editor'
import { flushAll } from './editor/saveRegistry'
import { isProtected } from '../../shared/protection'
import { STATUS_LABEL } from '../../shared/changes'
import { isAtOrUnder } from '../../shared/fileNames'
import { ReviewEndedNotice } from './review/ReviewEndedNotice'
import { ReviewPane } from './review/ReviewPane'
import { useReviewState } from './review/useReviewState'
import { SettingsDialog } from './settings/SettingsDialog'
import { FileTree } from './tree/FileTree'
import type { Selection } from './tree/selection'
import { ProtectDialog } from './tree/ProtectDialog'
import { sortTree } from './tree/sortTree'
import { useFileActions } from './tree/useFileActions'
import { ThemePicker } from './theme/ThemePicker'
import { useTheme } from './theme/useTheme'

const UNREADABLE =
  "Couldn't read .canonball/project.json. The AI can't change any files until it's fixed."

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

function inTree(nodes: TreeNode[], relPath: string): boolean {
  return nodes.some(
    (n) =>
      n.relPath === relPath ||
      (n.children !== undefined && isAtOrUnder(relPath, n.relPath) && inTree(n.children, relPath))
  )
}

function App(): React.JSX.Element {
  const { theme, setTheme } = useTheme()
  const [project, setProject] = useState<ProjectInfo | null>(null)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const [selectedPath, setSelectedPath] = useState<string | null>(null)
  /**
   * Why the last review of the open file ended undecided, until dismissed. `gone`: the
   * review state no longer lists the ended review.
   */
  const [reviewEnded, setReviewEnded] = useState<{
    relPath: string
    error: string
    gone: boolean
  } | null>(null)
  const [selection, setSelection] = useState<Selection>({ paths: [], anchor: null })
  const [refreshed, setRefreshed] = useState<{ root: string; tree: TreeNode[] } | null>(null)
  const [protectionState, setProtectionState] = useState<{
    root: string
    protection: ProjectProtection
  } | null>(null)
  const [protectBusy, setProtectBusy] = useState(false)
  const [protectError, setProtectError] = useState<string | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  // Bumped whenever an AI connection changes; the chat panel reloads on it.
  const [aiVersion, setAiVersion] = useState(0)
  // Bumped when an accepted AI change rewrote the open file; the editor reloads on it.
  const [reloadToken, setReloadToken] = useState(0)
  // A suggested new file opened from the chat; it has no file on disk until it is accepted.
  const [openedNew, setOpenedNew] = useState<string | null>(null)
  const switching = useRef(false)
  const saving = useRef(false)

  /**
   * Open or create a project. Everything typed so far is saved first; if that
   * fails the current project stays open, so no text is left behind.
   */
  const switchProject = useCallback(
    async (pick: () => Promise<ProjectInfo | null>): Promise<void> => {
      if (switching.current) return
      switching.current = true
      setError(null)
      setPending(true)
      try {
        try {
          await flushAll()
        } catch (e) {
          setError(`Couldn't save your changes, so the project was not switched: ${message(e)}`)
          return
        }
        const info = await pick()
        if (info) {
          setSelectedPath(null)
          setRefreshed(null)
          setProtectionState(null)
          setProtectError(null)
          setProject(info)
        }
      } catch (e) {
        setError(message(e))
      } finally {
        switching.current = false
        setPending(false)
      }
    },
    []
  )

  // Set below, once the file actions exist; the menu listener stays subscribed.
  const historyCommand = useRef<(command: 'undo' | 'redo') => void>(() => {})

  useEffect(
    () =>
      window.canonball.onMenuCommand((command) => {
        switch (command) {
          case 'open-settings':
            setSettingsOpen(true)
            break
          case 'open-project':
            void switchProject(() => window.canonball.openProjectDialog())
            break
          case 'new-project':
            void switchProject(() => window.canonball.newProjectDialog())
            break
          case 'undo':
          case 'redo':
            historyCommand.current(command)
            break
        }
      }),
    [switchProject]
  )

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const { lastProjectRoot } = await window.canonball.getSettings()
        if (lastProjectRoot) {
          const info = await window.canonball.openProject(lastProjectRoot)
          if (!cancelled) setProject(info)
        }
      } catch {
        // last project missing or unreadable: fall through to the welcome screen
      }
      if (!cancelled) setReady(true)
    })()
    return () => {
      cancelled = true
    }
  }, [])

  const root = project?.root
  useEffect(() => {
    if (!root) return
    const refresh = (): void => {
      window.canonball
        .refreshTree()
        .then((t) => setRefreshed({ root, tree: t }))
        .catch(() => {
          // keep the last known tree
        })
      window.canonball
        .getProjectProtection()
        .then((protection) => {
          if (!saving.current) setProtectionState({ root, protection })
        })
        .catch(() => {
          // keep the last known protection
        })
    }
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [root])

  const tree = refreshed && refreshed.root === project?.root ? refreshed.tree : project?.tree
  const protection =
    protectionState && protectionState.root === root
      ? protectionState.protection
      : project?.protection
  const sorted = useMemo(() => sortTree(tree ?? []), [tree])

  const reviewState = useReviewState(root ?? '')
  const reviewPaths = useMemo(
    () => new Set(reviewState.reviews.map((r) => r.relPath)),
    [reviewState]
  )

  // Main wrote a file (an accepted or undone AI change): show it in the tree and the editor.
  const selectedRef = useRef(selectedPath)
  useEffect(() => {
    selectedRef.current = selectedPath
  }, [selectedPath])
  useEffect(() => {
    if (!root) return
    return window.canonball.onReviewEvent((e) => {
      // A review of the file on screen ended undecided: say why, in the file.
      if (e.kind === 'chatStatus' && e.status === 'failed' && e.relPath === selectedRef.current) {
        setReviewEnded({ relPath: e.relPath, error: e.error ?? STATUS_LABEL.failed, gone: false })
      }
      if (e.kind !== 'fileWritten') return
      window.canonball
        .refreshTree()
        .then((t) => setRefreshed({ root, tree: t }))
        .catch(() => {
          // keep the last known tree
        })
      if (e.relPath === selectedRef.current) setReloadToken((n) => n + 1)
    })
  }, [root])

  // A new file whose review ended without it reaching disk (Reject) is let go of. The
  // tree is read again first: after an Accept the file is there, just not shown yet.
  const newGone =
    root !== undefined &&
    openedNew !== null &&
    openedNew === selectedPath &&
    !reviewState.reviews.some((r) => r.relPath === openedNew) &&
    !inTree(sorted, openedNew)
  useEffect(() => {
    if (!newGone || !root || openedNew === null) return
    let alive = true
    const gone = openedNew
    window.canonball
      .refreshTree()
      .then((t) => {
        if (!alive) return
        setRefreshed({ root, tree: t })
        if (inTree(t, gone)) return
        setOpenedNew(null)
        setSelectedPath((p) => (p === gone ? null : p))
        setSelection((prev) => ({
          paths: prev.paths.filter((p) => p !== gone),
          anchor: prev.anchor === gone ? null : prev.anchor
        }))
      })
      .catch(() => {
        // keep showing nothing; the next look tries again
      })
    return () => {
      alive = false
    }
  }, [newGone, root, openedNew])

  /** Open a file with changes waiting, as clicking it in the tree does. */
  const onOpenReview = (relPath: string): void => {
    setSelection({ paths: [relPath], anchor: relPath })
    setSelectedPath(relPath)
    setOpenedNew(
      reviewState.reviews.some((r) => r.relPath === relPath && r.kind === 'create') ? relPath : null
    )
  }

  const saveProtected = (paths: string[]): void => {
    if (!project || !protection || saving.current) return
    saving.current = true
    setError(null)
    setProtectError(null)
    setProtectBusy(true)
    const at = project.root
    window.canonball
      .setProtectedPaths(at, paths)
      .then((next) => {
        setProtectionState({ root: at, protection: next })
      })
      .catch((e) => setProtectError(message(e)))
      .finally(() => {
        saving.current = false
        setProtectBusy(false)
      })
  }

  const actions = useFileActions({
    project,
    tree: sorted,
    protection,
    selection,
    setSelection,
    selectedPath,
    setSelectedPath,
    setTree: (t) => {
      if (root) setRefreshed({ root, tree: t })
    },
    setProtection: (p) => {
      if (root) setProtectionState({ root, protection: p })
    },
    setError,
    savingRef: saving,
    reviewPaths
  })

  useEffect(() => {
    historyCommand.current = (command) => {
      const a = document.activeElement
      const inField =
        a instanceof HTMLInputElement ||
        a instanceof HTMLTextAreaElement ||
        (a instanceof HTMLElement && a.isContentEditable)
      if (actions.treeFocused && !actions.editing && !inField) void actions[command]()
      else if (command === 'undo') window.canonball.nativeUndo()
      else window.canonball.nativeRedo()
    }
  })

  const settingsDialog = settingsOpen ? (
    <SettingsDialog
      onClose={() => setSettingsOpen(false)}
      onChanged={() => setAiVersion((v) => v + 1)}
    />
  ) : null

  const selectedReview =
    selectedPath === null
      ? null
      : (reviewState.reviews.find((r) => r.relPath === selectedPath) ?? null)

  // The status arrives before the review state drops the ended review. Once it is gone, a
  // review listed again at the path is a new one, and the notice goes; so it does when
  // another file is opened. A new file that never reached disk is let go of, so the notice
  // stays through the empty panel.
  if (reviewEnded) {
    const listed = reviewState.reviews.some((r) => r.relPath === reviewEnded.relPath)
    if (
      (listed && reviewEnded.gone) ||
      (selectedPath !== null && selectedPath !== reviewEnded.relPath)
    ) {
      setReviewEnded(null)
    } else if (!listed && !reviewEnded.gone) {
      setReviewEnded({ ...reviewEnded, gone: true })
    }
  }
  const endedNotice = reviewEnded ? (
    <ReviewEndedNotice error={reviewEnded.error} onDismiss={() => setReviewEnded(null)} />
  ) : null

  /** The editor panel: a new-file review, the file itself, or nothing chosen. */
  const editorPanel = (at: ProjectInfo): React.JSX.Element => {
    if (selectedPath === null) {
      return (
        <>
          {endedNotice}
          <p className="editor-empty">Choose a file from the project</p>
        </>
      )
    }
    if (selectedReview?.kind === 'create') {
      return (
        <ReviewPane
          key={`${at.root}\0${selectedPath}`}
          root={at.root}
          relPath={selectedPath}
          version={selectedReview.version}
        />
      )
    }
    // A rejected new file never reached disk; once accepted it shows up in the tree.
    if (openedNew === selectedPath && !inTree(sorted, selectedPath)) {
      return (
        <>
          {endedNotice}
          <p className="editor-empty">Choose a file from the project</p>
        </>
      )
    }
    return (
      <Editor
        root={at.root}
        relPath={selectedPath}
        isProtected={isProtected((protection ?? at.protection).settings, selectedPath)}
        reloadToken={reloadToken}
        review={selectedReview}
        undoable={reviewState.undoable.some((u) => u.relPath === selectedPath)}
        reviewEnded={reviewEnded?.error ?? null}
        onReviewEndedDismiss={() => setReviewEnded(null)}
      />
    )
  }

  if (!ready) return <div className="app" />

  if (!project) {
    const pick = switchProject
    return (
      <div className="welcome" data-testid="welcome">
        <h1>Canonball</h1>
        <button disabled={pending} onClick={() => pick(() => window.canonball.openProjectDialog())}>
          Open Project…
        </button>
        <button disabled={pending} onClick={() => pick(() => window.canonball.newProjectDialog())}>
          New Project…
        </button>
        <button onClick={() => setSettingsOpen(true)}>Settings…</button>
        {error && <p role="alert">{error}</p>}
        {settingsDialog}
      </div>
    )
  }

  const dialog =
    protection && protection.needsProtectPrompt && !protection.unreadable ? (
      <ProtectDialog
        tree={sorted}
        initial={sorted.some((n) => n.kind === 'folder' && n.name === 'drafts') ? ['drafts'] : []}
        onDone={saveProtected}
        busy={protectBusy}
        error={protectError}
      />
    ) : null

  return (
    <div className="app">
      <aside data-testid="tree-panel">
        {error && (
          <p role="alert" className="cb-app-error">
            {error}
          </p>
        )}
        {protection?.unreadable && (
          <p role="alert" className="cb-app-error">
            {UNREADABLE}
          </p>
        )}
        <FileTree
          tree={sorted}
          selection={selection}
          onSelect={(next, open) => {
            setSelection(open ? { paths: [open], anchor: open } : next)
            if (open) setSelectedPath(open)
          }}
          protectedPaths={(protection ?? project.protection).settings.protected}
          onMenu={actions.onMenu}
          onKey={actions.onKey}
          onFocusChange={actions.onFocusChange}
          cutPaths={actions.cutPaths}
          editing={actions.editing}
          onEditSubmit={actions.onEditSubmit}
          onEditCancel={actions.onEditCancel}
          moves={actions.moves}
          expand={actions.expand}
          drag={actions.drag}
          reviewPaths={reviewPaths}
        />
        <footer className="cb-tree-footer">
          <ThemePicker value={theme} onChange={setTheme} />
        </footer>
      </aside>
      <main data-testid="editor-panel">{editorPanel(project)}</main>
      {dialog}
      {settingsDialog}
      <aside data-testid="chat-panel">
        <ChatPanel
          key={project.root}
          root={project.root}
          aiVersion={aiVersion}
          onOpenSettings={() => setSettingsOpen(true)}
          reviewState={reviewState}
          onOpenReview={onOpenReview}
        />
      </aside>
    </div>
  )
}

export default App
