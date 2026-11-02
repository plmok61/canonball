// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi, type Mock } from 'vitest'
import {
  act,
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import App from './App'
import { flushAll } from './editor/saveRegistry'
import { menuFor } from '../../shared/treeMenuItems'

vi.mock('./editor/saveRegistry', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./editor/saveRegistry')>()),
  flushAll: vi.fn()
}))

import type { MenuCommand } from '../../shared/types'
import type { ReviewEvent, ReviewState } from '../../shared/reviews'
let menu: ((cmd: MenuCommand) => void) | null = null
let reviewHandlers: ((e: ReviewEvent) => void)[] = []
const emitReview = (e: ReviewEvent): void => {
  for (const h of [...reviewHandlers]) h(e)
}

const noProtection = {
  settings: { version: 2 as const, protected: [] as string[] },
  needsProtectPrompt: false,
  unreadable: false
}

function stub(
  lastProjectRoot: string | null,
  newProjectDialog: Mock = vi.fn()
): Record<
  | 'openProjectDialog'
  | 'newProjectDialog'
  | 'openProject'
  | 'getProjectProtection'
  | 'setProtectedPaths'
  | 'changeProtectionMany'
  | 'showTreeMenu'
  | 'createEntry'
  | 'renameEntry'
  | 'pasteEntries'
  | 'duplicateEntries'
  | 'moveExact'
  | 'nativeUndo'
  | 'nativeRedo'
  | 'trashEntries'
  | 'restoreEntries'
  | 'removeCreated'
  | 'applyProtectionDelta'
  | 'revealEntry'
  | 'confirmDialog'
  | 'refreshTree'
  | 'getReviewState'
  | 'rejectFileChanges'
  | 'getReview'
  | 'listChats'
  | 'loadChat',
  Mock
> {
  const info = { root: '/p', name: 'p', tree: [], protection: noProtection }
  const api = {
    getSettings: vi.fn().mockResolvedValue({ lastProjectRoot, theme: 'system' }),
    openProject: vi.fn().mockResolvedValue(info),
    openProjectDialog: vi.fn(),
    newProjectDialog,
    refreshTree: vi.fn().mockResolvedValue([]),
    getAiStatus: vi.fn().mockResolvedValue({
      keys: { anthropic: false, openai: false, google: false },
      localUrl: null,
      model: null,
      encryptionAvailable: true
    }),
    listModels: vi.fn().mockResolvedValue({ models: [], errors: [] }),
    listChats: vi.fn().mockResolvedValue([]),
    loadChat: vi.fn(),
    getChatTabs: vi.fn().mockResolvedValue({ open: [], active: null }),
    setChatTabs: vi.fn().mockResolvedValue(undefined),
    deleteChat: vi.fn().mockResolvedValue(undefined),
    rejectChatChanges: vi.fn().mockResolvedValue(undefined),
    saveChat: vi.fn().mockResolvedValue(undefined),
    startChat: vi.fn().mockResolvedValue(undefined),
    cancelChat: vi.fn().mockResolvedValue(undefined),
    applyProposal: vi.fn(),
    rejectProposal: vi.fn().mockResolvedValue(undefined),
    onChatEvent: vi.fn(() => () => {}),
    getProjectProtection: vi.fn().mockResolvedValue(noProtection),
    setProtectedPaths: vi.fn().mockResolvedValue(noProtection),
    changeProtectionMany: vi
      .fn()
      .mockResolvedValue({ protection: noProtection, delta: { added: [], removed: [] } }),
    showTreeMenu: vi.fn().mockResolvedValue(null),
    confirmDialog: vi.fn().mockResolvedValue(true),
    createEntry: vi.fn(),
    renameEntry: vi.fn(),
    pasteEntries: vi.fn(),
    duplicateEntries: vi.fn(),
    moveExact: vi.fn(),
    nativeUndo: vi.fn(),
    nativeRedo: vi.fn(),
    trashEntries: vi.fn(),
    restoreEntries: vi.fn(),
    removeCreated: vi.fn(),
    applyProtectionDelta: vi.fn(),
    revealEntry: vi.fn().mockResolvedValue(undefined),
    getReviewState: vi.fn().mockResolvedValue({ reviews: [], undoable: [] }),
    onReviewEvent: vi.fn((handler: (e: ReviewEvent) => void) => {
      reviewHandlers.push(handler)
      return () => {
        reviewHandlers = reviewHandlers.filter((h) => h !== handler)
      }
    }),
    rejectFileChanges: vi.fn().mockResolvedValue(undefined),
    undoAccept: vi.fn().mockResolvedValue(undefined),
    getReview: vi.fn().mockResolvedValue(null),
    acceptChange: vi.fn().mockResolvedValue(undefined),
    rejectChange: vi.fn().mockResolvedValue(undefined),
    onMenuCommand: vi.fn((handler: (cmd: MenuCommand) => void) => {
      menu = handler
      return () => {
        if (menu === handler) menu = null
      }
    })
  }
  ;(window as unknown as { canonball: object }).canonball = api
  return api
}

beforeEach(() => {
  vi.mocked(flushAll).mockReset().mockResolvedValue(undefined)
})

afterEach(() => {
  cleanup()
  menu = null
  reviewHandlers = []
})

it('renders tree, editor and chat panels', async () => {
  stub('/p')
  render(<App />)
  expect(await screen.findByTestId('tree-panel')).toBeInTheDocument()
  expect(screen.getByTestId('editor-panel')).toBeInTheDocument()
  const chat = screen.getByTestId('chat-panel')
  expect(await within(chat).findByLabelText('Message')).toBeInTheDocument()
  expect(within(chat).getByRole('tab', { name: 'New chat' })).toBeInTheDocument()
  expect(
    await within(chat).findByText('Add an AI connection in Settings to start chatting.')
  ).toBeInTheDocument()
})

it('the chat panel gear opens AI settings', async () => {
  stub('/p')
  render(<App />)
  const chat = await screen.findByTestId('chat-panel')
  fireEvent.click(within(chat).getByRole('button', { name: 'AI settings' }))
  expect(await screen.findByRole('dialog', { name: 'AI connections' })).toBeInTheDocument()
})

it('shows welcome screen when no last project', async () => {
  stub(null)
  render(<App />)
  expect(await screen.findByRole('button', { name: 'Open Project…' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'New Project…' })).toBeInTheDocument()
  expect(screen.queryByTestId('tree-panel')).toBeNull()
})

it('shows an error when creating a project fails', async () => {
  stub(null, vi.fn().mockRejectedValue(new Error('Folder is not empty')))
  render(<App />)
  fireEvent.click(await screen.findByRole('button', { name: 'New Project…' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('Folder is not empty')
  expect(screen.getByRole('button', { name: 'New Project…' })).toBeEnabled()
})

it('the settings menu command opens the dialog and does not create a project', async () => {
  const create = vi.fn()
  const api = stub(null, create)
  render(<App />)
  await screen.findByTestId('welcome')
  act(() => menu!('open-settings'))
  expect(await screen.findByRole('dialog', { name: 'AI connections' })).toBeInTheDocument()
  expect(create).not.toHaveBeenCalled()
  expect(api.openProjectDialog).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Done' }))
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('Open Project from the menu awaits the flush before showing the dialog', async () => {
  const api = stub('/p')
  let finishFlush!: () => void
  vi.mocked(flushAll).mockReturnValue(new Promise<void>((r) => (finishFlush = r)))
  api.openProjectDialog.mockResolvedValue({
    root: '/q',
    name: 'q',
    tree: [{ name: 'other.md', relPath: 'other.md', kind: 'file' }],
    protection: noProtection
  })
  render(<App />)
  await screen.findByTestId('tree-panel')
  act(() => menu!('open-project'))
  await act(async () => {
    await new Promise((r) => setTimeout(r, 10))
  })
  expect(flushAll).toHaveBeenCalled()
  expect(api.openProjectDialog).not.toHaveBeenCalled()
  await act(async () => finishFlush())
  await waitFor(() => expect(api.openProjectDialog).toHaveBeenCalledTimes(1))
  expect(await screen.findByRole('treeitem', { name: /other/ })).toBeInTheDocument()
})

it('New Project from the menu does not switch when the flush fails', async () => {
  const api = stub('/p')
  vi.mocked(flushAll).mockRejectedValue(new Error('disk full'))
  render(<App />)
  await screen.findByTestId('tree-panel')
  act(() => menu!('new-project'))
  expect(await screen.findByRole('alert')).toHaveTextContent('disk full')
  expect(api.newProjectDialog).not.toHaveBeenCalled()
  expect(screen.getByTestId('tree-panel')).toBeInTheDocument()
})

const withCanon = (isProtected: boolean): typeof noProtection => ({
  ...noProtection,
  settings: { version: 2 as const, protected: isProtected ? ['canon'] : [] }
})

const canonTree = [{ name: 'canon', relPath: 'canon', kind: 'folder' as const, children: [] }]

it('warns when project settings are unreadable', async () => {
  const api = stub('/p')
  api.openProject.mockResolvedValue({
    root: '/p',
    name: 'p',
    tree: [],
    protection: { ...noProtection, unreadable: true }
  })
  render(<App />)
  expect(await screen.findByRole('alert')).toHaveTextContent(
    "Couldn't read .canonball/project.json. The AI can't change any files until it's fixed."
  )
})

function deferred<T>(): { promise: Promise<T>; resolve(v: T): void } {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

const canonTag = async (): Promise<HTMLElement | null> =>
  within(await screen.findByRole('region', { name: 'Protected' })).queryByText('canon')

it("discards an old project's focus-refresh protection after a switch", async () => {
  const api = stub('/p')
  api.openProject.mockResolvedValue({
    root: '/p',
    name: 'p',
    tree: canonTree,
    protection: withCanon(false)
  })
  const late = deferred<typeof noProtection>()
  api.getProjectProtection.mockReturnValue(late.promise)
  api.openProjectDialog.mockResolvedValue({
    root: '/q',
    name: 'q',
    tree: canonTree,
    protection: withCanon(true)
  })
  render(<App />)
  expect(await canonTag()).toBeNull()
  act(() => {
    window.dispatchEvent(new Event('focus'))
  })
  act(() => menu!('open-project'))
  await waitFor(() => expect(api.openProjectDialog).toHaveBeenCalled())
  await waitFor(async () => expect(await canonTag()).not.toBeNull())
  await act(async () => late.resolve(withCanon(false)))
  expect(await canonTag()).not.toBeNull()
})

it("shows the new project's protection after a switch", async () => {
  const api = stub('/p')
  api.openProject.mockResolvedValue({
    root: '/p',
    name: 'p',
    tree: canonTree,
    protection: { ...withCanon(false), needsProtectPrompt: true }
  })
  api.setProtectedPaths.mockResolvedValue(withCanon(true))
  api.openProjectDialog.mockResolvedValue({
    root: '/q',
    name: 'q',
    tree: canonTree,
    protection: withCanon(false)
  })
  render(<App />)
  fireEvent.click(await screen.findByRole('checkbox', { name: 'canon' }))
  fireEvent.click(screen.getByRole('button', { name: 'Done' }))
  await waitFor(() => expect(api.setProtectedPaths).toHaveBeenCalledWith('/p', ['canon']))
  await waitFor(async () => expect(await canonTag()).not.toBeNull())
  act(() => menu!('open-project'))
  await waitFor(() => expect(api.openProjectDialog).toHaveBeenCalled())
  await waitFor(async () => expect(await canonTag()).toBeNull())
})

const draftsTree = [
  {
    name: 'drafts',
    relPath: 'drafts',
    kind: 'folder' as const,
    children: [] as never[]
  }
]

it('asks which folders to protect when the project has no settings', async () => {
  const api = stub('/p')
  const prompt = { ...noProtection, needsProtectPrompt: true }
  api.openProject.mockResolvedValue({ root: '/p', name: 'p', tree: draftsTree, protection: prompt })
  api.setProtectedPaths.mockResolvedValue({
    ...noProtection,
    settings: { version: 2, protected: ['drafts'] }
  })
  render(<App />)
  expect(await screen.findByRole('dialog')).toBeInTheDocument()
  expect(screen.getByRole('checkbox', { name: 'drafts' })).toBeChecked()
  expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Done' }))
  await waitFor(() => expect(api.setProtectedPaths).toHaveBeenCalledWith('/p', ['drafts']))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})

it('does not ask when settings exist', async () => {
  stub('/p')
  render(<App />)
  await screen.findByTestId('tree-panel')
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('keeps the dialog open and shows the error inside it when saving protected folders fails', async () => {
  const api = stub('/p')
  api.openProject.mockResolvedValue({
    root: '/p',
    name: 'p',
    tree: draftsTree,
    protection: { ...noProtection, needsProtectPrompt: true }
  })
  api.setProtectedPaths.mockRejectedValueOnce(new Error('disk full'))
  render(<App />)
  fireEvent.click(await screen.findByRole('button', { name: 'Done' }))
  const dialog = screen.getByRole('dialog')
  expect(await within(dialog).findByRole('alert')).toHaveTextContent('disk full')
  expect(screen.getAllByText('disk full')).toHaveLength(1)
  await waitFor(() => expect(screen.getByRole('button', { name: 'Done' })).toBeEnabled())
  const retry = deferred<typeof noProtection>()
  api.setProtectedPaths.mockReturnValueOnce(retry.promise)
  fireEvent.click(screen.getByRole('button', { name: 'Done' }))
  expect(within(dialog).queryByRole('alert')).toBeNull()
  await act(async () => retry.resolve(noProtection))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(screen.queryByRole('alert')).toBeNull()
})

it('has no Prose folders button', async () => {
  stub('/p')
  render(<App />)
  await screen.findByTestId('tree-panel')
  expect(screen.queryByRole('button', { name: /prose folders/i })).toBeNull()
})

it('does not ask when settings are unreadable', async () => {
  const api = stub('/p')
  api.openProject.mockResolvedValue({
    root: '/p',
    name: 'p',
    tree: [],
    protection: { ...noProtection, unreadable: true, needsProtectPrompt: true }
  })
  render(<App />)
  await screen.findByTestId('tree-panel')
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('a written file refreshes the tree and reloads the open file', async () => {
  // jsdom lacks the layout APIs ProseMirror probes.
  Range.prototype.getBoundingClientRect = () => new DOMRect()
  Range.prototype.getClientRects = () =>
    ({
      length: 0,
      item: () => null,
      [Symbol.iterator]: [][Symbol.iterator]
    }) as unknown as DOMRectList
  document.elementFromPoint = () => null

  const api = stub('/p')
  const notesTree = [
    {
      name: 'notes',
      relPath: 'notes',
      kind: 'folder' as const,
      children: [
        { name: 'ideas.md', relPath: 'notes/ideas.md', kind: 'file' as const },
        { name: 'other.md', relPath: 'notes/other.md', kind: 'file' as const }
      ]
    }
  ]
  api.openProject.mockResolvedValue({
    root: '/p',
    name: 'p',
    tree: notesTree,
    protection: noProtection
  })
  const more = window.canonball as unknown as Record<string, Mock>
  Object.assign(more, {
    readDoc: vi.fn().mockResolvedValue({ content: 'old idea\n', mtimeMs: 1 }),
    writeDoc: vi.fn(),
    onFlushRequest: vi.fn(),
    lintGrammar: vi.fn(async (texts: string[]) => texts.map(() => []))
  })

  render(<App />)
  fireEvent.click(await screen.findByRole('button', { name: 'ideas' }))
  const page = screen.getByTestId('editor-panel')
  await waitFor(() => expect(page.querySelector('.ProseMirror')).toHaveTextContent('old idea'))

  // Another file: the tree refreshes, the open file is not read again.
  const reads = more.readDoc.mock.calls.length
  let refreshesBefore = more.refreshTree.mock.calls.length
  act(() => emitReview({ kind: 'fileWritten', relPath: 'notes/other.md' }))
  await waitFor(() => expect(more.refreshTree.mock.calls.length).toBeGreaterThan(refreshesBefore))
  await act(async () => {})
  expect(more.readDoc.mock.calls.length).toBe(reads)

  more.readDoc.mockResolvedValue({ content: 'new idea\n', mtimeMs: 2 })
  refreshesBefore = more.refreshTree.mock.calls.length
  act(() => emitReview({ kind: 'fileWritten', relPath: 'notes/ideas.md' }))
  await waitFor(() => expect(page.querySelector('.ProseMirror')).toHaveTextContent('new idea'))
  expect(more.refreshTree.mock.calls.length).toBeGreaterThan(refreshesBefore)
  expect(more.writeDoc).not.toHaveBeenCalled()
})

const menuTree = [
  { name: 'drafts', relPath: 'drafts', kind: 'folder' as const, children: [] as never[] },
  {
    name: 'notes',
    relPath: 'notes',
    kind: 'folder' as const,
    children: [{ name: 'a.md', relPath: 'notes/a.md', kind: 'file' as const }]
  }
]
const draftsProtected = {
  ...noProtection,
  settings: { version: 2 as const, protected: ['drafts'] }
}

function menuProject(): ReturnType<typeof stub> {
  const api = stub('/p')
  api.openProject.mockResolvedValue({
    root: '/p',
    name: 'p',
    tree: menuTree,
    protection: draftsProtected
  })
  // What disk holds, for the re-sync after a failed action.
  api.refreshTree.mockResolvedValue(menuTree)
  api.getProjectProtection.mockResolvedValue(draftsProtected)
  return api
}

const rightClick = async (region: 'Protected' | 'Project', name: string): Promise<void> => {
  fireEvent.contextMenu(within(await screen.findByRole('region', { name: region })).getByText(name))
}

it('right-click protect saves', async () => {
  const api = menuProject()
  api.showTreeMenu.mockResolvedValue('protect')
  render(<App />)
  await rightClick('Project', 'notes')
  await waitFor(() =>
    expect(api.changeProtectionMany).toHaveBeenCalledWith('/p', 'protect', ['notes'])
  )
  expect(api.showTreeMenu).toHaveBeenCalledWith(
    menuFor({ kind: 'folder', protectRule: 'protect', canPaste: false })
  )
})

it('stop protecting saves', async () => {
  const api = menuProject()
  api.showTreeMenu.mockResolvedValue('unprotect')
  render(<App />)
  await rightClick('Protected', 'drafts')
  await waitFor(() =>
    expect(api.changeProtectionMany).toHaveBeenCalledWith('/p', 'unprotect', ['drafts'])
  )
  expect(api.showTreeMenu).toHaveBeenCalledWith(
    menuFor({ kind: 'folder', protectRule: 'unprotect', canPaste: false })
  )
})

it('no menu while the settings file is unreadable', async () => {
  const api = menuProject()
  api.openProject.mockResolvedValue({
    root: '/p',
    name: 'p',
    tree: menuTree,
    protection: { ...noProtection, unreadable: true }
  })
  render(<App />)
  await rightClick('Project', 'notes')
  await act(async () => {})
  expect(api.showTreeMenu).not.toHaveBeenCalled()
})

it('a dismissed menu writes nothing', async () => {
  const api = menuProject()
  api.showTreeMenu.mockResolvedValue(null)
  render(<App />)
  await rightClick('Project', 'notes')
  await waitFor(() => expect(api.showTreeMenu).toHaveBeenCalled())
  await act(async () => {})
  expect(api.changeProtectionMany).not.toHaveBeenCalled()
})

it('a second action during a save is ignored', async () => {
  const api = menuProject()
  api.showTreeMenu.mockResolvedValue('protect')
  const d = deferred<{
    protection: typeof draftsProtected
    delta: { added: string[]; removed: string[] }
  }>()
  api.changeProtectionMany.mockReturnValue(d.promise)
  render(<App />)
  await rightClick('Project', 'notes')
  await waitFor(() => expect(api.changeProtectionMany).toHaveBeenCalledTimes(1))
  await rightClick('Project', 'notes')
  await act(async () => {})
  expect(api.changeProtectionMany).toHaveBeenCalledTimes(1)
  expect(api.showTreeMenu).toHaveBeenCalledTimes(1)
  await act(async () =>
    d.resolve({ protection: draftsProtected, delta: { added: [], removed: [] } })
  )
})

it('a failed save shows the app error and leaves the sections unchanged', async () => {
  const api = menuProject()
  api.showTreeMenu.mockResolvedValue('protect')
  api.changeProtectionMany.mockRejectedValue(new Error('disk full'))
  render(<App />)
  await rightClick('Project', 'notes')
  expect(await screen.findByRole('alert')).toHaveTextContent('disk full')
  const prot = screen.getByRole('region', { name: 'Protected' })
  expect(within(prot).getByText('drafts')).toBeInTheDocument()
  expect(within(prot).queryByText('notes')).toBeNull()
})

it("protecting the open file's folder updates the banner", async () => {
  const api = menuProject()
  api.showTreeMenu.mockResolvedValue('protect')
  api.changeProtectionMany.mockResolvedValue({
    protection: { ...noProtection, settings: { version: 2, protected: ['notes'] } },
    delta: { added: ['notes'], removed: [] }
  })
  Object.assign(api, {
    readDoc: vi.fn().mockResolvedValue({ content: 'hello\n', mtimeMs: 1 }),
    writeDoc: vi.fn(),
    onFlushRequest: vi.fn(),
    lintGrammar: vi.fn(async (texts: string[]) => texts.map(() => []))
  })
  render(<App />)
  fireEvent.click(await screen.findByRole('button', { name: 'a' }))
  await waitFor(() =>
    expect(screen.getByTestId('editor-panel').querySelector('.ProseMirror')).toHaveTextContent(
      'hello'
    )
  )
  expect(screen.queryByText("Protected — AI won't edit")).toBeNull()
  await rightClick('Project', 'notes')
  expect(await screen.findByText("Protected — AI won't edit")).toBeInTheDocument()
  expect((api as unknown as Record<string, Mock>).writeDoc).not.toHaveBeenCalled()
})

// ---- File actions ----

type Node = { name: string; relPath: string; kind: 'file' | 'folder'; children?: Node[] }
const file = (relPath: string): Node => ({
  name: relPath.split('/').pop()!,
  relPath,
  kind: 'file'
})
const folder = (relPath: string, children: Node[] = []): Node => ({
  name: relPath.split('/').pop()!,
  relPath,
  kind: 'folder',
  children
})
const actionTree = [folder('canon'), folder('drafts'), folder('notes', [file('notes/a.md')])]
const renamedTree = [folder('canon'), folder('drafts'), folder('notes', [file('notes/b.md')])]

/** A project with the editor's dependencies stubbed, so files can be opened. */
function actionProject(): ReturnType<typeof stub> & Record<'readDoc' | 'writeDoc', Mock> {
  Range.prototype.getBoundingClientRect = () => new DOMRect()
  Range.prototype.getClientRects = () =>
    ({
      length: 0,
      item: () => null,
      [Symbol.iterator]: [][Symbol.iterator]
    }) as unknown as DOMRectList
  document.elementFromPoint = () => null
  const api = stub('/p')
  api.openProject.mockResolvedValue({
    root: '/p',
    name: 'p',
    tree: actionTree,
    protection: draftsProtected
  })
  const more = {
    readDoc: vi.fn().mockResolvedValue({ content: '', mtimeMs: 1 }),
    writeDoc: vi.fn(),
    onFlushRequest: vi.fn(),
    lintGrammar: vi.fn(async (texts: string[]) => texts.map(() => []))
  }
  Object.assign(api, more)
  return api as ReturnType<typeof stub> & Record<'readDoc' | 'writeDoc', Mock>
}

const treeBox = (): HTMLElement => screen.getByRole('group', { name: 'Files' })
const focusTree = (): void => act(() => treeBox().focus())
const key = (k: string, mods: { metaKey?: boolean; shiftKey?: boolean } = {}): void => {
  fireEvent.keyDown(treeBox(), { key: k, ...mods })
}
const pathLabel = (): HTMLElement | null =>
  within(screen.getByTestId('editor-panel')).queryByText(/^notes\//)

async function openA(): Promise<void> {
  fireEvent.click(await screen.findByRole('button', { name: 'a' }))
  await waitFor(() => expect(pathLabel()).toHaveTextContent('notes/a.md'))
}

async function renameAToB(api: ReturnType<typeof actionProject>): Promise<void> {
  api.renameEntry.mockResolvedValue({
    tree: renamedTree,
    protection: draftsProtected,
    move: { from: 'notes/a.md', to: 'notes/b.md' }
  })
  api.showTreeMenu.mockResolvedValueOnce('rename')
  await rightClick('Project', 'a')
  const box = await screen.findByRole('textbox', { name: 'Name' })
  fireEvent.change(box, { target: { value: 'b' } })
  fireEvent.keyDown(box, { key: 'Enter' })
  await waitFor(() => expect(api.renameEntry).toHaveBeenCalledWith('/p', 'notes/a.md', 'b'))
  await screen.findByRole('button', { name: 'b' })
}

it('rename the open file keeps it open at the new path', async () => {
  const api = actionProject()
  render(<App />)
  await openA()
  await renameAToB(api)
  await waitFor(() => expect(pathLabel()).toHaveTextContent('notes/b.md'))
  expect(screen.queryByRole('textbox', { name: 'Name' })).toBeNull()
})

it('renaming a folder that holds the open file saves first', async () => {
  const api = actionProject()
  api.renameEntry.mockResolvedValue({
    tree: [folder('canon'), folder('drafts'), folder('ideas', [file('ideas/a.md')])],
    protection: draftsProtected,
    move: { from: 'notes', to: 'ideas' }
  })
  render(<App />)
  await openA()
  vi.mocked(flushAll).mockClear()
  api.showTreeMenu.mockResolvedValueOnce('rename')
  await rightClick('Project', 'notes')
  const box = await screen.findByRole('textbox', { name: 'Name' })
  fireEvent.change(box, { target: { value: 'ideas' } })
  fireEvent.keyDown(box, { key: 'Enter' })
  await waitFor(() => expect(api.renameEntry).toHaveBeenCalledWith('/p', 'notes', 'ideas'))
  expect(flushAll).toHaveBeenCalled()
  expect(vi.mocked(flushAll).mock.invocationCallOrder[0]).toBeLessThan(
    api.renameEntry.mock.invocationCallOrder[0]
  )
  await waitFor(() =>
    expect(within(screen.getByTestId('editor-panel')).getByText('ideas/a.md')).toBeInTheDocument()
  )
})

it('trash asks first', async () => {
  const api = actionProject()
  api.confirmDialog.mockResolvedValue(false)
  api.showTreeMenu.mockResolvedValueOnce('trash')
  render(<App />)
  await rightClick('Project', 'a')
  await waitFor(() =>
    expect(api.confirmDialog).toHaveBeenCalledWith({
      message: 'Move "a" to the Trash?',
      ok: 'Move to Trash'
    })
  )
  await act(async () => {})
  expect(api.trashEntries).not.toHaveBeenCalled()
})

it('trashing a folder says it includes everything, and closes the open file inside it', async () => {
  const api = actionProject()
  api.trashEntries.mockResolvedValue({
    tree: [folder('canon'), folder('drafts')],
    protection: draftsProtected,
    trashed: [{ id: 't1', from: 'notes', protectedEntries: [] }]
  })
  render(<App />)
  await openA()
  api.showTreeMenu.mockResolvedValueOnce('trash')
  await rightClick('Project', 'notes')
  await waitFor(() => expect(api.trashEntries).toHaveBeenCalledWith('/p', ['notes']))
  expect(api.confirmDialog).toHaveBeenCalledWith({
    message: 'Move "notes" to the Trash?',
    detail: 'This includes everything in it.',
    ok: 'Move to Trash'
  })
  expect(await screen.findByText('Choose a file from the project')).toBeInTheDocument()
})

it('a trash that fails partway re-syncs the tree and closes the open file if it moved', async () => {
  const api = actionProject()
  render(<App />)
  await openA()
  api.trashEntries.mockRejectedValue(new Error('EPERM: operation not permitted'))
  // Main kept the moves it finished: `notes` is gone from disk.
  api.refreshTree.mockResolvedValue([folder('canon'), folder('drafts')])
  api.getProjectProtection.mockClear()
  const refreshesBefore = api.refreshTree.mock.calls.length
  api.showTreeMenu.mockResolvedValueOnce('trash')
  await rightClick('Project', 'notes')
  await waitFor(() => expect(api.trashEntries).toHaveBeenCalledWith('/p', ['notes']))
  expect(await screen.findByText(/EPERM/)).toBeInTheDocument()
  await waitFor(() => expect(api.refreshTree.mock.calls.length).toBeGreaterThan(refreshesBefore))
  expect(api.getProjectProtection).toHaveBeenCalled()
  expect(await screen.findByText('Choose a file from the project')).toBeInTheDocument()
  await waitFor(() => expect(screen.queryByRole('button', { name: 'notes' })).toBeNull())
})

it('a failed action whose refreshed tree still has the open file keeps it open', async () => {
  const api = actionProject()
  render(<App />)
  await openA()
  api.trashEntries.mockRejectedValue(new Error('EPERM: operation not permitted'))
  api.refreshTree.mockResolvedValue(actionTree)
  const refreshesBefore = api.refreshTree.mock.calls.length
  api.showTreeMenu.mockResolvedValueOnce('trash')
  await rightClick('Project', 'notes')
  expect(await screen.findByText(/EPERM/)).toBeInTheDocument()
  await waitFor(() => expect(api.refreshTree.mock.calls.length).toBeGreaterThan(refreshesBefore))
  await act(async () => {})
  expect(pathLabel()).toHaveTextContent('notes/a.md')
})

it('copy then paste into a folder', async () => {
  const api = actionProject()
  api.pasteEntries.mockResolvedValue({
    tree: actionTree,
    protection: draftsProtected,
    created: ['canon/a.md'],
    moves: []
  })
  render(<App />)
  await openA()
  focusTree()
  key('c', { metaKey: true })
  fireEvent.click(screen.getByRole('button', { name: 'canon' }))
  key('v', { metaKey: true })
  await waitFor(() =>
    expect(api.pasteEntries).toHaveBeenCalledWith('/p', 'copy', ['notes/a.md'], 'canon')
  )
})

it('Cmd+Z in the tree undoes the rename', async () => {
  const api = actionProject()
  api.moveExact.mockResolvedValue({ tree: actionTree, protection: draftsProtected })
  render(<App />)
  await openA()
  await renameAToB(api)
  await waitFor(() => expect(treeBox()).toHaveFocus())
  act(() => menu!('undo'))
  await waitFor(() =>
    expect(api.moveExact).toHaveBeenCalledWith('/p', [{ from: 'notes/b.md', to: 'notes/a.md' }])
  )
  await waitFor(() => expect(pathLabel()).toHaveTextContent('notes/a.md'))
})

it('undo failure shows the error line', async () => {
  const api = actionProject()
  api.moveExact.mockRejectedValue(
    new Error('Error invoking remote method \'file:moveExact\': Error: "a.md" already exists')
  )
  render(<App />)
  await renameAToB(api)
  focusTree()
  act(() => menu!('undo'))
  expect(await screen.findByRole('alert')).toHaveTextContent('Can\'t undo: "a.md" already exists')
})

it('keys do nothing when the tree is not focused', async () => {
  const api = actionProject()
  render(<App />)
  await openA()
  focusTree()
  const input = within(screen.getByTestId('chat-panel')).getByLabelText('Message')
  act(() => input.focus())
  fireEvent.keyDown(input, { key: 'Backspace', metaKey: true })
  key('Backspace', { metaKey: true })
  await act(async () => {})
  expect(api.confirmDialog).not.toHaveBeenCalled()
  expect(api.trashEntries).not.toHaveBeenCalled()
})

it('switching projects clears the clipboard', async () => {
  const api = actionProject()
  api.openProjectDialog.mockResolvedValue({
    root: '/q',
    name: 'q',
    tree: [folder('canon')],
    protection: noProtection
  })
  render(<App />)
  await openA()
  focusTree()
  key('c', { metaKey: true })
  act(() => menu!('open-project'))
  await waitFor(() => expect(api.openProjectDialog).toHaveBeenCalled())
  await waitFor(() => expect(screen.queryByRole('button', { name: 'notes' })).toBeNull())
  fireEvent.click(screen.getByRole('button', { name: 'canon' }))
  focusTree()
  key('v', { metaKey: true })
  await act(async () => {})
  expect(api.pasteEntries).not.toHaveBeenCalled()
})

it('New File opens the created file', async () => {
  const api = actionProject()
  api.createEntry.mockResolvedValue({
    tree: [
      folder('canon', [file('canon/ch.md')]),
      folder('drafts'),
      folder('notes', [file('notes/a.md')])
    ],
    protection: draftsProtected,
    relPath: 'canon/ch.md'
  })
  api.showTreeMenu.mockResolvedValueOnce('new-file')
  render(<App />)
  await rightClick('Project', 'canon')
  const box = await screen.findByRole('textbox', { name: 'Name' })
  fireEvent.change(box, { target: { value: 'ch' } })
  fireEvent.keyDown(box, { key: 'Enter' })
  await waitFor(() => expect(api.createEntry).toHaveBeenCalledWith('/p', 'file', 'canon', 'ch'))
  await waitFor(() =>
    expect(within(screen.getByTestId('editor-panel')).getByText('canon/ch.md')).toBeInTheDocument()
  )
  await waitFor(() => expect(treeBox()).toHaveFocus())
})

it('undoing a new file with text in it asks first', async () => {
  const api = actionProject()
  api.createEntry.mockResolvedValue({
    tree: [
      folder('canon', [file('canon/ch.md')]),
      folder('drafts'),
      folder('notes', [file('notes/a.md')])
    ],
    protection: draftsProtected,
    relPath: 'canon/ch.md'
  })
  api.showTreeMenu.mockResolvedValueOnce('new-file')
  render(<App />)
  await rightClick('Project', 'canon')
  const box = await screen.findByRole('textbox', { name: 'Name' })
  fireEvent.change(box, { target: { value: 'ch' } })
  fireEvent.keyDown(box, { key: 'Enter' })
  await waitFor(() => expect(api.createEntry).toHaveBeenCalled())
  api.readDoc.mockResolvedValue({ content: 'Some words\n', mtimeMs: 2 })
  api.confirmDialog.mockResolvedValue(false)
  await waitFor(() => expect(treeBox()).toHaveFocus())
  act(() => menu!('undo'))
  await waitFor(() =>
    expect(api.confirmDialog).toHaveBeenCalledWith({
      message: 'Undo New File? "ch" has text in it. It will go to the Trash.',
      ok: 'Undo'
    })
  )
  await act(async () => {})
  expect(api.removeCreated).not.toHaveBeenCalled()
})

it('arrow keys move the selection and Return renames it', async () => {
  const api = actionProject()
  render(<App />)
  await screen.findByRole('button', { name: 'a' })
  focusTree()
  key('ArrowDown')
  key('ArrowDown')
  key('ArrowDown')
  key('ArrowDown')
  // drafts (protected), canon, notes, then a
  const row = screen.getByRole('button', { name: 'a' }).closest('[role="treeitem"]')
  expect(row).toHaveAttribute('aria-selected', 'true')
  key('Enter')
  expect(await screen.findByRole('textbox', { name: 'Name' })).toHaveValue('a')
  expect(api.renameEntry).not.toHaveBeenCalled()
})

it('protecting from the menu with no change pushes nothing to undo', async () => {
  const api = actionProject()
  api.showTreeMenu.mockResolvedValueOnce('protect')
  render(<App />)
  await rightClick('Project', 'canon')
  await waitFor(() => expect(api.changeProtectionMany).toHaveBeenCalled())
  focusTree()
  act(() => menu!('undo'))
  await act(async () => {})
  expect(api.applyProtectionDelta).not.toHaveBeenCalled()
})

it('a new file in a collapsed nested folder stays shown after the box closes', async () => {
  const api = actionProject()
  const nested = [folder('canon'), folder('drafts'), folder('notes', [folder('notes/sub')])]
  api.openProject.mockResolvedValue({
    root: '/p',
    name: 'p',
    tree: nested,
    protection: draftsProtected
  })
  api.createEntry.mockResolvedValue({
    tree: [
      folder('canon'),
      folder('drafts'),
      folder('notes', [folder('notes/sub', [file('notes/sub/x.md')])])
    ],
    protection: draftsProtected,
    relPath: 'notes/sub/x.md'
  })
  api.showTreeMenu.mockResolvedValueOnce('new-file')
  render(<App />)
  await rightClick('Project', 'sub')
  const box = await screen.findByRole('textbox', { name: 'Name' })
  fireEvent.change(box, { target: { value: 'x' } })
  fireEvent.keyDown(box, { key: 'Enter' })
  await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Name' })).toBeNull())
  expect(screen.getByRole('button', { name: 'x' })).toBeInTheDocument()
})

it('a cut pasted back into its own folder keeps the clipboard', async () => {
  const api = actionProject()
  api.pasteEntries.mockResolvedValue({
    tree: actionTree,
    protection: draftsProtected,
    created: [],
    moves: []
  })
  render(<App />)
  await openA()
  focusTree()
  key('x', { metaKey: true })
  key('v', { metaKey: true })
  await waitFor(() => expect(api.pasteEntries).toHaveBeenCalledTimes(1))
  await act(async () => {})
  key('v', { metaKey: true })
  await waitFor(() => expect(api.pasteEntries).toHaveBeenCalledTimes(2))
  expect(screen.getByRole('button', { name: 'a' }).closest('.cb-row')).toHaveClass('cb-row-cut')
  focusTree()
  act(() => menu!('undo'))
  await act(async () => {})
  expect(api.moveExact).not.toHaveBeenCalled()
})

it('a folder selected with its own child protects the folder only', async () => {
  const api = actionProject()
  api.showTreeMenu.mockResolvedValueOnce('protect')
  render(<App />)
  fireEvent.click(await screen.findByRole('button', { name: 'notes' }), { metaKey: true })
  fireEvent.click(screen.getByRole('button', { name: 'a' }), { metaKey: true })
  await rightClick('Project', 'notes')
  await waitFor(() =>
    expect(api.changeProtectionMany).toHaveBeenCalledWith('/p', 'protect', ['notes'])
  )
  expect(api.showTreeMenu).toHaveBeenCalledWith(
    menuFor({ kind: 'multi', protectRule: 'protect', canPaste: false })
  )
})

it('the undo menu command with the editor focused uses native undo, not file undo', async () => {
  const api = actionProject()
  api.moveExact.mockResolvedValue({ tree: actionTree, protection: draftsProtected })
  render(<App />)
  await openA()
  await renameAToB(api)
  const input = within(screen.getByTestId('chat-panel')).getByLabelText('Message')
  act(() => input.focus())
  act(() => menu!('undo'))
  await act(async () => {})
  expect(api.nativeUndo).toHaveBeenCalledTimes(1)
  expect(api.moveExact).not.toHaveBeenCalled()
  act(() => menu!('redo'))
  expect(api.nativeRedo).toHaveBeenCalledTimes(1)
})

it('the undo menu command with the tree focused and nothing to undo does nothing', async () => {
  const api = actionProject()
  render(<App />)
  await openA()
  focusTree()
  act(() => menu!('undo'))
  act(() => menu!('redo'))
  await act(async () => {})
  expect(api.nativeUndo).not.toHaveBeenCalled()
  expect(api.nativeRedo).not.toHaveBeenCalled()
  expect(api.moveExact).not.toHaveBeenCalled()
})

it('Cmd+Z in the tree is left for the menu accelerator', async () => {
  const api = actionProject()
  render(<App />)
  await openA()
  focusTree()
  const ev = createEvent.keyDown(treeBox(), { key: 'z', metaKey: true })
  fireEvent(treeBox(), ev)
  expect(ev.defaultPrevented).toBe(false)
  expect(api.moveExact).not.toHaveBeenCalled()
})

it('undo while the name box is open is native text undo, not file undo', async () => {
  const api = actionProject()
  api.moveExact.mockResolvedValue({ tree: actionTree, protection: draftsProtected })
  render(<App />)
  await openA()
  await renameAToB(api)
  await waitFor(() => expect(treeBox()).toHaveFocus())
  api.showTreeMenu.mockResolvedValueOnce('rename')
  await rightClick('Project', 'b')
  const box = await screen.findByRole('textbox', { name: 'Name' })
  act(() => box.focus())
  act(() => menu!('undo'))
  await act(async () => {})
  expect(api.nativeUndo).toHaveBeenCalledTimes(1)
  expect(api.moveExact).not.toHaveBeenCalled()
})

function dnd(): { dataTransfer: Record<string, unknown> } {
  return {
    dataTransfer: {
      types: ['application/x-canonball-paths'],
      setData: vi.fn(),
      effectAllowed: '',
      dropEffect: ''
    }
  }
}

async function dragAOnto(
  init: { altKey?: boolean },
  onto = 'canon'
): Promise<ReturnType<typeof actionProject>> {
  const api = actionProject()
  api.pasteEntries.mockResolvedValue({
    tree: actionTree,
    protection: draftsProtected,
    created: ['canon/a.md'],
    moves: [{ from: 'notes/a.md', to: 'canon/a.md' }]
  })
  render(<App />)
  await openA()
  const from = screen.getByRole('button', { name: 'a' }).closest('.cb-row')!
  const to = screen.getByRole('button', { name: onto }).closest('.cb-row')!
  const t = dnd()
  fireEvent.dragStart(from, t)
  for (const make of [createEvent.dragOver, createEvent.drop]) {
    const ev = make(to, t)
    Object.defineProperty(ev, 'altKey', { value: !!init.altKey })
    fireEvent(to, ev)
  }
  return api
}

it('drag a file onto a folder moves it', async () => {
  const api = await dragAOnto({})
  await waitFor(() =>
    expect(api.pasteEntries).toHaveBeenCalledWith('/p', 'move', ['notes/a.md'], 'canon')
  )
})

it('option-drop copies', async () => {
  const api = await dragAOnto({ altKey: true })
  await waitFor(() =>
    expect(api.pasteEntries).toHaveBeenCalledWith('/p', 'copy', ['notes/a.md'], 'canon')
  )
})

it('a drop that is not from the tree is ignored', async () => {
  const api = actionProject()
  render(<App />)
  await openA()
  const to = screen.getByRole('button', { name: 'canon' }).closest('.cb-row')!
  fireEvent.drop(to, { dataTransfer: { types: ['Files'] } })
  expect(api.pasteEntries).not.toHaveBeenCalled()
})

it('option-drop on the items own folder copies (duplicates) there', async () => {
  const api = await dragAOnto({ altKey: true }, 'notes')
  await waitFor(() =>
    expect(api.pasteEntries).toHaveBeenCalledWith('/p', 'copy', ['notes/a.md'], 'notes')
  )
})

it('a plain drop on the items own folder does nothing', async () => {
  const api = await dragAOnto({}, 'notes')
  await act(async () => {})
  expect(api.pasteEntries).not.toHaveBeenCalled()
})

const twoFiles = [
  folder('canon'),
  folder('drafts'),
  folder('notes', [file('notes/a.md'), file('notes/b.md')])
]

async function openTwo(): Promise<ReturnType<typeof actionProject>> {
  const api = actionProject()
  const p = await api.openProject()
  api.openProject.mockResolvedValue({ ...p, tree: twoFiles })
  render(<App />)
  await openA()
  return api
}

const rowButton = (name: string): Element =>
  screen.getByRole('button', { name }).closest('.cb-row')!

it('dragging a selected row drags the whole selection', async () => {
  const api = await openTwo()
  api.pasteEntries.mockResolvedValue({
    tree: twoFiles,
    protection: draftsProtected,
    created: [],
    moves: []
  })
  fireEvent.click(screen.getByRole('button', { name: 'b' }), { metaKey: true })
  const t = dnd()
  fireEvent.dragStart(rowButton('a'), t)
  fireEvent.dragOver(rowButton('canon'), t)
  fireEvent.drop(rowButton('canon'), t)
  await waitFor(() =>
    expect(api.pasteEntries).toHaveBeenCalledWith(
      '/p',
      'move',
      ['notes/a.md', 'notes/b.md'],
      'canon'
    )
  )
})

it('dragging an unselected row selects just that row', async () => {
  await openTwo()
  fireEvent.dragStart(rowButton('b'), dnd())
  expect(rowButton('b').closest('[role="treeitem"]')).toHaveAttribute('aria-selected', 'true')
  expect(rowButton('a').closest('[role="treeitem"]')).toHaveAttribute('aria-selected', 'false')
})

it('a move-drop that moves nothing pushes no history step', async () => {
  const api = actionProject()
  api.pasteEntries.mockResolvedValue({
    tree: actionTree,
    protection: draftsProtected,
    created: [],
    moves: []
  })
  render(<App />)
  await openA()
  const t = dnd()
  fireEvent.dragStart(rowButton('a'), t)
  fireEvent.dragOver(rowButton('canon'), t)
  fireEvent.drop(rowButton('canon'), t)
  await waitFor(() => expect(api.pasteEntries).toHaveBeenCalledTimes(1))
  await act(async () => {})
  focusTree()
  act(() => menu!('undo'))
  await act(async () => {})
  expect(api.moveExact).not.toHaveBeenCalled()
})

// ---- Reviews ----

const ONE = "This file has AI changes waiting. They'll be rejected."
const MANY = "These files have AI changes waiting. They'll be rejected."

function reviewing(
  api: ReturnType<typeof actionProject>,
  paths: string[],
  kind: 'edit' | 'create' = 'edit'
): ReviewState {
  const state: ReviewState = {
    reviews: paths.map((relPath) => ({ relPath, kind, version: 1, waiting: 1, waitingByChat: {} })),
    undoable: []
  }
  api.getReviewState.mockResolvedValue(state)
  return state
}

const VIEW_A = {
  relPath: 'notes/a.md',
  kind: 'edit' as const,
  version: 1,
  base: 'old\n',
  spots: [{ id: 's0', baseStart: 0, baseEnd: 1, removed: ['old\n'], added: ['new\n'], owners: [] }]
}

const CHAT_ID = '11111111-1111-4111-8111-111111111111'

/** A saved chat whose reply changed `relPath`, waiting on that chat. */
function chatChanged(
  api: ReturnType<typeof actionProject>,
  state: ReviewState,
  relPath: string,
  kind: 'edit' | 'create' = 'edit'
): void {
  for (const r of state.reviews) r.waitingByChat = { [CHAT_ID]: 1 }
  const at = '2026-10-01T00:00:00.000Z'
  api.listChats.mockResolvedValue([{ id: CHAT_ID, title: 'Mara', updatedAt: at }])
  api.loadChat.mockResolvedValue({
    version: 1,
    id: CHAT_ID,
    title: 'Mara',
    createdAt: at,
    updatedAt: at,
    messages: [
      { role: 'user', content: 'update it', at },
      { role: 'assistant', content: 'Done.', at, changes: [{ relPath, kind, status: 'pending' }] }
    ]
  })
}

it('the chat panel gets the review state, and Review opens the file', async () => {
  Element.prototype.scrollIntoView = vi.fn()
  const api = actionProject()
  const state = reviewing(api, ['notes/a.md'])
  chatChanged(api, state, 'notes/a.md')
  api.getReview.mockResolvedValue(VIEW_A)
  render(<App />)
  const chat = await screen.findByTestId('chat-panel')
  expect(await within(chat).findByText('1 waiting')).toBeInTheDocument()
  fireEvent.click(within(chat).getByRole('button', { name: 'Review' }))
  expect(await screen.findByText('AI suggested 1 change to this file')).toBeInTheDocument()
  expect(pathLabel()).toHaveTextContent('notes/a.md')
  expect(screen.getByText('a').closest('[role="treeitem"]')).toHaveAttribute(
    'aria-selected',
    'true'
  )
  expect(screen.getByLabelText('Changes waiting')).toBeInTheDocument()
})

it('a new-file review shows the review pane in place of the editor', async () => {
  Element.prototype.scrollIntoView = vi.fn()
  const api = actionProject()
  const state = reviewing(api, ['notes/new.md'], 'create')
  chatChanged(api, state, 'notes/new.md', 'create')
  api.getReview.mockResolvedValue({
    relPath: 'notes/new.md',
    kind: 'create',
    version: 1,
    base: '',
    spots: [{ id: 's0', baseStart: 0, baseEnd: 0, removed: [], added: ['Fresh.\n'], owners: [] }]
  })
  render(<App />)
  const chat = await screen.findByTestId('chat-panel')
  fireEvent.click(await within(chat).findByRole('button', { name: 'Review' }))
  expect(await screen.findByText('AI suggested this new file')).toBeInTheDocument()
  expect(api.getReview).toHaveBeenCalledWith('/p', 'notes/new.md')
  expect(api.readDoc).not.toHaveBeenCalledWith('notes/new.md')
  expect(screen.getByTestId('editor-panel').querySelector('.cb-status')).toBeNull()
  // Rejected: the file never existed, so nothing is open.
  api.getReviewState.mockResolvedValue({ reviews: [], undoable: [] })
  act(() => emitReview({ kind: 'changed' }))
  expect(await screen.findByText('Choose a file from the project')).toBeInTheDocument()
  expect(api.readDoc).not.toHaveBeenCalledWith('notes/new.md')
  // The selection let go of it: a same-named file appearing later is not opened.
  await act(async () => {})
  api.refreshTree.mockResolvedValue([
    folder('canon'),
    folder('drafts'),
    folder('notes', [file('notes/a.md'), file('notes/new.md')])
  ])
  await act(async () => {
    window.dispatchEvent(new Event('focus'))
  })
  await screen.findByRole('button', { name: 'new' })
  expect(screen.getByText('Choose a file from the project')).toBeInTheDocument()
  expect(api.readDoc).not.toHaveBeenCalledWith('notes/new.md')
})

it('a file written during review shows its new text once the review ends', async () => {
  Element.prototype.scrollIntoView = vi.fn()
  const api = actionProject()
  api.readDoc.mockResolvedValue({ content: 'old\n', mtimeMs: 1 })
  reviewing(api, ['notes/a.md'])
  api.getReview.mockResolvedValue(VIEW_A)
  render(<App />)
  await screen.findByLabelText('Changes waiting')
  fireEvent.click(screen.getByRole('button', { name: 'a' }))
  expect(await screen.findByText('AI suggested 1 change to this file')).toBeInTheDocument()
  // Accept all: main writes the file, then the review ends.
  api.readDoc.mockResolvedValue({ content: 'new\n', mtimeMs: 2 })
  act(() => emitReview({ kind: 'fileWritten', relPath: 'notes/a.md' }))
  api.getReviewState.mockResolvedValue({
    reviews: [],
    undoable: [{ relPath: 'notes/a.md', reviewId: 'review-1' }]
  })
  act(() => emitReview({ kind: 'changed' }))
  await waitFor(() => expect(screen.queryByText(/AI suggested/)).toBeNull())
  const page = (): Element | null =>
    screen.getByTestId('editor-panel').querySelector('.cb-page .ProseMirror')
  await waitFor(() => expect(page()).toHaveTextContent('new'))
  await waitFor(() => expect(page()).toHaveAttribute('contenteditable', 'true'))
  expect(screen.getByText('Changes accepted')).toBeInTheDocument()
  expect(api.writeDoc).not.toHaveBeenCalled()
})

it('undoing a rename of a file in review warns and rejects first', async () => {
  const api = actionProject()
  api.moveExact.mockResolvedValue({ tree: actionTree, protection: draftsProtected })
  render(<App />)
  await renameAToB(api)
  reviewing(api, ['notes/b.md'])
  act(() => emitReview({ kind: 'changed' }))
  await screen.findByLabelText('Changes waiting')
  api.confirmDialog.mockClear()
  focusTree()
  act(() => menu!('undo'))
  await waitFor(() =>
    expect(api.moveExact).toHaveBeenCalledWith('/p', [{ from: 'notes/b.md', to: 'notes/a.md' }])
  )
  expect(api.confirmDialog).toHaveBeenCalledWith({ message: ONE, ok: 'Continue' })
  expect(api.rejectFileChanges).toHaveBeenCalledWith('/p', ['notes/b.md'])
  expect(api.rejectFileChanges.mock.invocationCallOrder[0]).toBeLessThan(
    api.moveExact.mock.invocationCallOrder[0]
  )
})

it('cancelling the warning on undo leaves the file and its review alone', async () => {
  const api = actionProject()
  api.moveExact.mockResolvedValue({ tree: actionTree, protection: draftsProtected })
  render(<App />)
  await renameAToB(api)
  reviewing(api, ['notes/b.md'])
  act(() => emitReview({ kind: 'changed' }))
  await screen.findByLabelText('Changes waiting')
  api.confirmDialog.mockClear().mockResolvedValue(false)
  focusTree()
  act(() => menu!('undo'))
  await waitFor(() => expect(api.confirmDialog).toHaveBeenCalledTimes(1))
  await act(async () => {})
  expect(api.moveExact).not.toHaveBeenCalled()
  expect(api.rejectFileChanges).not.toHaveBeenCalled()
  // The step is still there to undo later.
  api.confirmDialog.mockResolvedValue(true)
  act(() => menu!('undo'))
  await waitFor(() => expect(api.moveExact).toHaveBeenCalled())
})

it('redoing a trash of a file in review warns first', async () => {
  const api = actionProject()
  api.trashEntries.mockResolvedValue({
    tree: [folder('canon'), folder('drafts'), folder('notes')],
    protection: draftsProtected,
    trashed: [{ id: 't1', from: 'notes/a.md', protectedEntries: [] }]
  })
  api.restoreEntries.mockResolvedValue({ tree: actionTree, protection: draftsProtected })
  render(<App />)
  api.showTreeMenu.mockResolvedValueOnce('trash')
  await rightClick('Project', 'a')
  await waitFor(() => expect(api.trashEntries).toHaveBeenCalledTimes(1))
  focusTree()
  act(() => menu!('undo'))
  await waitFor(() => expect(api.restoreEntries).toHaveBeenCalled())
  reviewing(api, ['notes/a.md'])
  act(() => emitReview({ kind: 'changed' }))
  await screen.findByLabelText('Changes waiting')
  api.confirmDialog.mockClear()
  focusTree()
  act(() => menu!('redo'))
  await waitFor(() => expect(api.trashEntries).toHaveBeenCalledTimes(2))
  expect(api.confirmDialog).toHaveBeenCalledWith({ message: ONE, ok: 'Continue' })
  expect(api.rejectFileChanges).toHaveBeenCalledWith('/p', ['notes/a.md'])
})

it('a cut pasted back into its own folder does not warn', async () => {
  const api = actionProject()
  reviewing(api, ['notes/a.md'])
  api.pasteEntries.mockResolvedValue({
    tree: actionTree,
    protection: draftsProtected,
    created: [],
    moves: []
  })
  render(<App />)
  await screen.findByLabelText('Changes waiting')
  fireEvent.click(screen.getByRole('button', { name: 'a' }))
  focusTree()
  key('x', { metaKey: true })
  key('v', { metaKey: true })
  await waitFor(() =>
    expect(api.pasteEntries).toHaveBeenCalledWith('/p', 'move', ['notes/a.md'], 'notes')
  )
  expect(api.confirmDialog).not.toHaveBeenCalled()
  expect(api.rejectFileChanges).not.toHaveBeenCalled()
})

it('trashing a file in review warns, rejects, then trashes', async () => {
  const api = actionProject()
  reviewing(api, ['notes/a.md'])
  api.trashEntries.mockResolvedValue({
    tree: [folder('canon'), folder('drafts'), folder('notes')],
    protection: draftsProtected,
    trashed: [{ id: 't1', from: 'notes/a.md', protectedEntries: [] }]
  })
  render(<App />)
  await screen.findByLabelText('Changes waiting')
  api.showTreeMenu.mockResolvedValueOnce('trash')
  await rightClick('Project', 'a')
  await waitFor(() => expect(api.trashEntries).toHaveBeenCalledWith('/p', ['notes/a.md']))
  expect(api.confirmDialog).toHaveBeenNthCalledWith(1, { message: ONE, ok: 'Continue' })
  expect(api.rejectFileChanges).toHaveBeenCalledWith('/p', ['notes/a.md'])
  expect(api.rejectFileChanges.mock.invocationCallOrder[0]).toBeLessThan(
    api.trashEntries.mock.invocationCallOrder[0]
  )
})

it('cancelling the warning leaves the file and its review alone', async () => {
  const api = actionProject()
  reviewing(api, ['notes/a.md'])
  api.confirmDialog.mockResolvedValue(false)
  render(<App />)
  await screen.findByLabelText('Changes waiting')
  api.showTreeMenu.mockResolvedValueOnce('trash')
  await rightClick('Project', 'a')
  await waitFor(() => expect(api.confirmDialog).toHaveBeenCalledTimes(1))
  await act(async () => {})
  expect(api.confirmDialog).toHaveBeenCalledWith({ message: ONE, ok: 'Continue' })
  expect(api.rejectFileChanges).not.toHaveBeenCalled()
  expect(api.trashEntries).not.toHaveBeenCalled()
})

it('declining the trash confirm after the warning rejects nothing', async () => {
  const api = actionProject()
  reviewing(api, ['notes/a.md'])
  api.confirmDialog.mockResolvedValueOnce(true).mockResolvedValueOnce(false)
  render(<App />)
  await screen.findByLabelText('Changes waiting')
  api.showTreeMenu.mockResolvedValueOnce('trash')
  await rightClick('Project', 'a')
  await waitFor(() => expect(api.confirmDialog).toHaveBeenCalledTimes(2))
  await act(async () => {})
  expect(api.rejectFileChanges).not.toHaveBeenCalled()
  expect(api.trashEntries).not.toHaveBeenCalled()
})

it('a folder with several files in review uses the plural warning', async () => {
  const api = actionProject()
  reviewing(api, ['notes/a.md', 'notes/b.md', 'canon/x.md'])
  api.renameEntry.mockResolvedValue({
    tree: [folder('canon'), folder('drafts'), folder('ideas', [file('ideas/a.md')])],
    protection: draftsProtected,
    move: { from: 'notes', to: 'ideas' }
  })
  render(<App />)
  await screen.findByLabelText('Changes waiting')
  api.showTreeMenu.mockResolvedValueOnce('rename')
  await rightClick('Project', 'notes')
  const box = await screen.findByRole('textbox', { name: 'Name' })
  fireEvent.change(box, { target: { value: 'ideas' } })
  fireEvent.keyDown(box, { key: 'Enter' })
  await waitFor(() => expect(api.renameEntry).toHaveBeenCalledWith('/p', 'notes', 'ideas'))
  expect(api.confirmDialog).toHaveBeenCalledWith({ message: MANY, ok: 'Continue' })
  expect(api.rejectFileChanges).toHaveBeenCalledWith('/p', ['notes/a.md', 'notes/b.md'])
  expect(api.rejectFileChanges.mock.invocationCallOrder[0]).toBeLessThan(
    api.renameEntry.mock.invocationCallOrder[0]
  )
})

it('cancelling the warning on rename keeps the name', async () => {
  const api = actionProject()
  reviewing(api, ['notes/a.md'])
  api.confirmDialog.mockResolvedValue(false)
  render(<App />)
  await screen.findByLabelText('Changes waiting')
  api.showTreeMenu.mockResolvedValueOnce('rename')
  await rightClick('Project', 'a')
  const box = await screen.findByRole('textbox', { name: 'Name' })
  fireEvent.change(box, { target: { value: 'b' } })
  fireEvent.keyDown(box, { key: 'Enter' })
  await waitFor(() => expect(api.confirmDialog).toHaveBeenCalled())
  await act(async () => {})
  expect(api.renameEntry).not.toHaveBeenCalled()
  expect(api.rejectFileChanges).not.toHaveBeenCalled()
})

it('dragging a file in review warns before moving it; copying does not', async () => {
  const api = actionProject()
  reviewing(api, ['notes/a.md'])
  api.pasteEntries.mockResolvedValue({
    tree: actionTree,
    protection: draftsProtected,
    created: ['canon/a.md'],
    moves: [{ from: 'notes/a.md', to: 'canon/a.md' }]
  })
  render(<App />)
  await screen.findByLabelText('Changes waiting')
  const dragTo = (altKey: boolean): void => {
    const from = screen.getByRole('button', { name: 'a' }).closest('.cb-row')!
    const to = screen.getByRole('button', { name: 'canon' }).closest('.cb-row')!
    const t = dnd()
    fireEvent.dragStart(from, t)
    for (const make of [createEvent.dragOver, createEvent.drop]) {
      const ev = make(to, t)
      Object.defineProperty(ev, 'altKey', { value: altKey })
      fireEvent(to, ev)
    }
  }
  dragTo(true)
  await waitFor(() =>
    expect(api.pasteEntries).toHaveBeenCalledWith('/p', 'copy', ['notes/a.md'], 'canon')
  )
  expect(api.confirmDialog).not.toHaveBeenCalled()
  dragTo(false)
  await waitFor(() =>
    expect(api.pasteEntries).toHaveBeenCalledWith('/p', 'move', ['notes/a.md'], 'canon')
  )
  expect(api.confirmDialog).toHaveBeenCalledWith({ message: ONE, ok: 'Continue' })
  expect(api.rejectFileChanges).toHaveBeenCalledWith('/p', ['notes/a.md'])
  expect(api.rejectFileChanges.mock.invocationCallOrder[0]).toBeLessThan(
    api.pasteEntries.mock.invocationCallOrder[1]
  )
})

it('protecting a folder with a file in review warns first', async () => {
  const api = actionProject()
  reviewing(api, ['notes/a.md'])
  api.showTreeMenu.mockResolvedValue('protect')
  render(<App />)
  await screen.findByLabelText('Changes waiting')
  await rightClick('Project', 'notes')
  await waitFor(() =>
    expect(api.changeProtectionMany).toHaveBeenCalledWith('/p', 'protect', ['notes'])
  )
  expect(api.confirmDialog).toHaveBeenCalledWith({ message: ONE, ok: 'Continue' })
  expect(api.rejectFileChanges.mock.invocationCallOrder[0]).toBeLessThan(
    api.changeProtectionMany.mock.invocationCallOrder[0]
  )
})

it('actions on files with no review do not warn', async () => {
  const api = actionProject()
  reviewing(api, ['canon/x.md'])
  api.trashEntries.mockResolvedValue({
    tree: [folder('canon'), folder('drafts')],
    protection: draftsProtected,
    trashed: [{ id: 't1', from: 'notes', protectedEntries: [] }]
  })
  api.showTreeMenu.mockResolvedValueOnce('trash')
  render(<App />)
  await waitFor(() => expect(api.getReviewState).toHaveBeenCalled())
  await act(async () => {})
  await rightClick('Project', 'notes')
  await waitFor(() => expect(api.trashEntries).toHaveBeenCalled())
  expect(api.confirmDialog).toHaveBeenCalledTimes(1)
  expect(api.rejectFileChanges).not.toHaveBeenCalled()
})

it('a review that ends as failed shows its reason in the file until dismissed', async () => {
  Element.prototype.scrollIntoView = vi.fn()
  const api = actionProject()
  api.readDoc.mockResolvedValue({ content: 'old\n', mtimeMs: 1 })
  reviewing(api, ['notes/a.md'])
  api.getReview.mockResolvedValue(VIEW_A)
  render(<App />)
  await screen.findByLabelText('Changes waiting')
  fireEvent.click(screen.getByRole('button', { name: 'a' }))
  expect(await screen.findByText('AI suggested 1 change to this file')).toBeInTheDocument()
  const failed = (relPath: string): void =>
    emitReview({
      kind: 'chatStatus',
      chatId: CHAT_ID,
      relPath,
      reviewId: 'review-1',
      status: 'failed',
      error: 'This file changed after the AI suggested the edit.'
    })
  // A failure for another file says nothing here.
  act(() => failed('notes/b.md'))
  api.getReviewState.mockResolvedValue({ reviews: [], undoable: [] })
  act(() => {
    failed('notes/a.md')
    emitReview({ kind: 'changed' })
  })
  await waitFor(() => expect(screen.queryByText('AI suggested 1 change to this file')).toBeNull())
  const panel = screen.getByTestId('editor-panel')
  const notice = await within(panel).findByRole('alert')
  expect(notice).toHaveClass('cb-review-ended')
  expect(notice).toHaveTextContent('This file changed after the AI suggested the edit.')
  fireEvent.click(within(notice).getByRole('button', { name: 'Dismiss' }))
  expect(within(panel).queryByRole('alert')).toBeNull()
})

it('a new review for the file takes the ended-review notice away', async () => {
  Element.prototype.scrollIntoView = vi.fn()
  const api = actionProject()
  api.readDoc.mockResolvedValue({ content: 'old\n', mtimeMs: 1 })
  render(<App />)
  fireEvent.click(await screen.findByRole('button', { name: 'a' }))
  const panel = screen.getByTestId('editor-panel')
  await waitFor(() => expect(panel.querySelector('.cb-page .ProseMirror')).toBeTruthy())
  act(() =>
    emitReview({
      kind: 'chatStatus',
      chatId: CHAT_ID,
      relPath: 'notes/a.md',
      reviewId: 'review-1',
      status: 'failed',
      error: 'Gone.'
    })
  )
  expect(within(panel).getByRole('alert')).toHaveTextContent('Gone.')
  reviewing(api, ['notes/a.md'])
  api.getReview.mockResolvedValue(VIEW_A)
  act(() => emitReview({ kind: 'changed' }))
  expect(await screen.findByText('AI suggested 1 change to this file')).toBeInTheDocument()
  expect(within(panel).queryByText('Gone.')).toBeNull()
})

it('a new-file review that ends as failed shows its reason', async () => {
  Element.prototype.scrollIntoView = vi.fn()
  const api = actionProject()
  const state = reviewing(api, ['notes/new.md'], 'create')
  chatChanged(api, state, 'notes/new.md', 'create')
  api.getReview.mockResolvedValue({
    relPath: 'notes/new.md',
    kind: 'create',
    version: 1,
    base: '',
    spots: [{ id: 's0', baseStart: 0, baseEnd: 0, removed: [], added: ['Fresh.\n'], owners: [] }]
  })
  render(<App />)
  const chat = await screen.findByTestId('chat-panel')
  fireEvent.click(await within(chat).findByRole('button', { name: 'Review' }))
  expect(await screen.findByText('AI suggested this new file')).toBeInTheDocument()
  api.getReviewState.mockResolvedValue({ reviews: [], undoable: [] })
  act(() => {
    emitReview({
      kind: 'chatStatus',
      chatId: CHAT_ID,
      relPath: 'notes/new.md',
      reviewId: 'review-1',
      status: 'failed',
      error: 'Something went wrong with that file.'
    })
    emitReview({ kind: 'changed' })
  })
  expect(await screen.findByText('Choose a file from the project')).toBeInTheDocument()
  await act(async () => {})
  const panel = screen.getByTestId('editor-panel')
  expect(within(panel).getByRole('alert')).toHaveTextContent('Something went wrong with that file.')
})
