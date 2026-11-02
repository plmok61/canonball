// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi, type Mock } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { ChatPanel } from './ChatPanel'
import { flushAll } from '../editor/saveRegistry'
import type {
  AiStatus,
  ChatEvent,
  ChatRequest,
  ChatSummary,
  ChatThread,
  ModelList
} from '../../../shared/ai'
import type { ChatTabs, ReviewState } from '../../../shared/reviews'

// Per-thread behaviour is tested in ChatTab.test.tsx; this covers the header and the tabs.

const status = (over: Partial<AiStatus> = {}): AiStatus => ({
  keys: { anthropic: true, openai: true, google: false },
  localUrl: null,
  model: { provider: 'openai', model: 'gpt-a' },
  encryptionAvailable: true,
  ...over
})

const twoProviders: ModelList = {
  models: [
    { provider: 'anthropic', model: 'claude-x', label: 'Claude X' },
    { provider: 'openai', model: 'gpt-a', label: 'GPT A' },
    { provider: 'openai', model: 'gpt-b', label: 'GPT B' }
  ],
  errors: []
}

vi.mock('../editor/saveRegistry', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../editor/saveRegistry')>()),
  flushAll: vi.fn()
}))

beforeEach(() => {
  vi.mocked(flushAll).mockReset().mockResolvedValue(undefined)
})

/** Every mounted tab listens; each ignores events for other requests. */
let chatHandlers: ((e: ChatEvent) => void)[] = []

type Api = Record<
  | 'getAiStatus'
  | 'setModel'
  | 'listModels'
  | 'startChat'
  | 'cancelChat'
  | 'listChats'
  | 'loadChat'
  | 'saveChat'
  | 'undoAccept'
  | 'getChatTabs'
  | 'setChatTabs'
  | 'deleteChat'
  | 'rejectChatChanges'
  | 'writeDoc'
  | 'onChatEvent'
  | 'onReviewEvent',
  Mock
>

function stub(
  opts: {
    status?: AiStatus
    models?: ModelList
    chats?: ChatSummary[]
    threads?: Record<string, ChatThread>
    tabs?: ChatTabs
  } = {}
): Api {
  const s = opts.status ?? status()
  const api: Api = {
    getAiStatus: vi.fn().mockResolvedValue(s),
    setModel: vi.fn(async (choice) => ({ ...s, model: choice })),
    listModels: vi.fn().mockResolvedValue(opts.models ?? twoProviders),
    startChat: vi.fn().mockResolvedValue(undefined),
    cancelChat: vi.fn().mockResolvedValue(undefined),
    listChats: vi.fn().mockResolvedValue(opts.chats ?? []),
    loadChat: vi.fn(async (id: string) => {
      const t = opts.threads?.[id]
      if (!t) throw new Error('Chat not found')
      return t
    }),
    saveChat: vi.fn().mockResolvedValue(undefined),
    undoAccept: vi.fn().mockResolvedValue(undefined),
    getChatTabs: vi.fn().mockResolvedValue(opts.tabs ?? { open: [], active: null }),
    setChatTabs: vi.fn().mockResolvedValue(undefined),
    deleteChat: vi.fn().mockResolvedValue(undefined),
    rejectChatChanges: vi.fn().mockResolvedValue(undefined),
    writeDoc: vi.fn().mockResolvedValue(undefined),
    onChatEvent: vi.fn((handler: (e: ChatEvent) => void) => {
      chatHandlers.push(handler)
      return () => {
        chatHandlers = chatHandlers.filter((h) => h !== handler)
      }
    }),
    onReviewEvent: vi.fn(() => () => {})
  }
  ;(window as unknown as { canonball: object }).canonball = api
  return api
}

afterEach(() => {
  cleanup()
  chatHandlers = []
  vi.restoreAllMocks()
})

/** The tab on screen; hidden tabs stay mounted but have no role in the tree. */
const shownTab = (): HTMLElement => screen.getByRole('tabpanel')

async function sendMessage(api: Api, text: string): Promise<ChatRequest> {
  await waitFor(() => expect(screen.getByLabelText('Model')).toHaveValue('openai:gpt-a'))
  const box = await within(shownTab()).findByLabelText('Message')
  const before = api.startChat.mock.calls.length
  fireEvent.change(box, { target: { value: text } })
  fireEvent.keyDown(box, { key: 'Enter' })
  await waitFor(() => expect(api.startChat).toHaveBeenCalledTimes(before + 1))
  return api.startChat.mock.calls[before][0] as ChatRequest
}

const fire = (e: ChatEvent): void => {
  act(() => {
    for (const h of [...chatHandlers]) h(e)
  })
}

const panel = (over: Partial<React.ComponentProps<typeof ChatPanel>> = {}): React.JSX.Element => (
  <ChatPanel
    root="/p"
    aiVersion={0}
    reviewState={{ reviews: [], undoable: [] }}
    onOpenSettings={vi.fn()}
    onOpenReview={vi.fn()}
    {...over}
  />
)

const tabNames = (): string[] => screen.getAllByRole('tab').map((t) => t.textContent ?? '')
const selectedTab = (): HTMLElement =>
  screen.getAllByRole('tab').find((t) => t.getAttribute('aria-selected') === 'true')!

it('lists models grouped by provider and saves the choice', async () => {
  const api = stub()
  render(panel())
  const select = await screen.findByLabelText('Model')
  await waitFor(() => expect(select).toHaveValue('openai:gpt-a'))
  const groups = select.querySelectorAll('optgroup')
  expect([...groups].map((g) => g.label)).toEqual(['Anthropic', 'OpenAI'])
  expect(within(groups[1] as HTMLElement).getAllByRole('option')).toHaveLength(2)
  fireEvent.change(select, { target: { value: 'anthropic:claude-x' } })
  await waitFor(() =>
    expect(api.setModel).toHaveBeenCalledWith({ provider: 'anthropic', model: 'claude-x' })
  )
  await waitFor(() => expect(select).toHaveValue('anthropic:claude-x'))
})

it('the tab sends with the chosen model', async () => {
  const api = stub()
  render(panel())
  const req = await sendMessage(api, 'hi')
  expect(req.model).toEqual({ provider: 'openai', model: 'gpt-a' })
})

it('keeps a chosen model that is missing from the list and shows its id', async () => {
  stub({ status: status({ model: { provider: 'local', model: 'llama3:8b' } }) })
  render(panel())
  const select = await screen.findByLabelText('Model')
  await waitFor(() => expect(select).toHaveValue('local:llama3:8b'))
  expect(within(select).getByRole('option', { name: 'llama3:8b' })).toBeInTheDocument()
})

it('offers a disabled Choose a model option when none is chosen', async () => {
  stub({ status: status({ model: null }) })
  render(panel())
  const select = await screen.findByLabelText('Model')
  await waitFor(() => expect(select).toHaveValue(''))
  expect(within(select).getByRole('option', { name: 'Choose a model' })).toBeDisabled()
  fireEvent.change(await screen.findByLabelText('Message'), { target: { value: 'hi' } })
  expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Start a brainstorm session' })).toBeDisabled()
})

it('shows per-provider model errors', async () => {
  stub({
    models: {
      models: [{ provider: 'openai', model: 'gpt-a', label: 'GPT A' }],
      errors: [{ provider: 'anthropic', message: 'The Anthropic API key was rejected.' }]
    }
  })
  render(panel())
  expect(
    await screen.findByText('Anthropic: The Anthropic API key was rejected.')
  ).toBeInTheDocument()
})

it('refetches models when aiVersion changes', async () => {
  const api = stub()
  const { rerender } = render(panel())
  await waitFor(() => expect(api.listModels).toHaveBeenCalledTimes(1))
  rerender(panel({ aiVersion: 1 }))
  await waitFor(() => expect(api.listModels).toHaveBeenCalledTimes(2))
  expect(api.getAiStatus).toHaveBeenCalledTimes(2)
})

it('prompts to add a connection when none is configured', async () => {
  stub({
    status: status({ keys: { anthropic: false, openai: false, google: false }, model: null }),
    models: { models: [], errors: [] }
  })
  const onOpenSettings = vi.fn()
  render(panel({ onOpenSettings }))
  expect(
    await screen.findByText('Add an AI connection in Settings to start chatting.')
  ).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Open Settings' }))
  expect(onOpenSettings).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByRole('button', { name: 'AI settings' }))
  expect(onOpenSettings).toHaveBeenCalledTimes(2)
})

const A = '11111111-1111-4111-8111-111111111111'
const B = '22222222-2222-4222-8222-222222222222'
const C = '33333333-3333-4333-8333-333333333333'

const threadA: ChatThread = {
  version: 1,
  id: A,
  title: 'Mara’s family',
  createdAt: '2026-10-01T00:00:00.000Z',
  updatedAt: '2026-10-01T00:00:00.000Z',
  messages: [
    { role: 'user', content: 'who are her parents', at: '2026-10-01T00:00:00.000Z' },
    {
      role: 'assistant',
      content: 'I updated her note.',
      at: '2026-10-01T00:00:01.000Z',
      changes: [{ relPath: 'canon/mara.md', kind: 'edit', status: 'pending' }]
    }
  ]
}
const threadB: ChatThread = {
  version: 1,
  id: B,
  title: 'Harbor timeline',
  createdAt: '2026-10-02T00:00:00.000Z',
  updatedAt: '2026-10-02T00:00:00.000Z',
  messages: [{ role: 'user', content: 'when did the harbor flood', at: '2026-10-02T00:00:00.000Z' }]
}
const summary = (t: ChatThread): ChatSummary => ({
  id: t.id,
  title: t.title,
  updatedAt: t.updatedAt
})
/** Newest first, as listChats returns them. */
const summaries: ChatSummary[] = [summary(threadB), summary(threadA)]
const threads = { [A]: threadA, [B]: threadB }

const waitingOnA: ReviewState = {
  reviews: [
    {
      relPath: 'canon/mara.md',
      kind: 'edit',
      version: 1,
      waiting: 2,
      waitingByChat: { [A]: 2 }
    }
  ],
  undoable: []
}

it('opens remembered tabs and activates the remembered one', async () => {
  const api = stub({ chats: summaries, threads, tabs: { open: [A, B], active: B } })
  render(panel())
  await waitFor(() => expect(tabNames()).toEqual(['Mara’s family', 'Harbor timeline']))
  expect(selectedTab()).toHaveTextContent('Harbor timeline')
  expect(await within(shownTab()).findByText('when did the harbor flood')).toBeInTheDocument()
  expect(within(shownTab()).queryByText('who are her parents')).toBeNull()
  expect(api.getChatTabs).toHaveBeenCalledWith('/p')
  expect(api.loadChat).toHaveBeenCalledWith(A)
  expect(api.loadChat).toHaveBeenCalledWith(B)
  // Clicking a tab switches to it.
  fireEvent.click(screen.getByRole('tab', { name: 'Mara’s family' }))
  expect(selectedTab()).toHaveTextContent('Mara’s family')
  expect(within(shownTab()).getByText('who are her parents')).toBeInTheDocument()
})

it('drops a remembered chat that no longer exists', async () => {
  stub({ chats: summaries, threads, tabs: { open: [C, A], active: C } })
  render(panel())
  await waitFor(() => expect(tabNames()).toEqual(['Mara’s family']))
  expect(selectedTab()).toHaveTextContent('Mara’s family')
  expect(await within(shownTab()).findByText('who are her parents')).toBeInTheDocument()
})

it('with nothing remembered, opens the newest chat', async () => {
  stub({ chats: summaries, threads })
  render(panel())
  await waitFor(() => expect(tabNames()).toEqual(['Harbor timeline']))
  expect(await within(shownTab()).findByText('when did the harbor flood')).toBeInTheDocument()
})

it('with no chats at all, opens one empty tab', async () => {
  stub()
  render(panel())
  await waitFor(() => expect(tabNames()).toEqual(['New chat']))
  expect(selectedTab()).toHaveTextContent('New chat')
  expect(screen.getByRole('tablist')).toBeInTheDocument()
})

it('new chat opens a tab and switches to it', async () => {
  stub({ chats: summaries, threads })
  render(panel())
  await waitFor(() => expect(tabNames()).toEqual(['Harbor timeline']))
  fireEvent.click(screen.getByRole('button', { name: 'New chat' }))
  expect(screen.getAllByRole('tab')).toHaveLength(2)
  expect(selectedTab()).toHaveTextContent('New chat')
  expect(within(shownTab()).queryByText('when did the harbor flood')).toBeNull()
})

it('a new chat takes its title once saved', async () => {
  const api = stub()
  render(panel())
  await waitFor(() => expect(tabNames()).toEqual(['New chat']))
  await sendMessage(api, 'Who is the villain?')
  await waitFor(() => expect(tabNames()).toEqual(['Who is the villain?']))
  const id = (api.saveChat.mock.calls[0][1] as ChatThread).id
  await waitFor(() =>
    expect(api.setChatTabs).toHaveBeenCalledWith('/p', { open: [id], active: id })
  )
})

it('closing the last tab leaves one empty tab', async () => {
  stub({ chats: summaries, threads })
  render(panel())
  await waitFor(() => expect(tabNames()).toEqual(['Harbor timeline']))
  fireEvent.click(screen.getByRole('button', { name: 'Close Harbor timeline' }))
  await waitFor(() => expect(tabNames()).toEqual(['New chat']))
  expect(selectedTab()).toHaveTextContent('New chat')
})

it('closing the active tab activates the one to its right, else its left', async () => {
  stub({ chats: summaries, threads, tabs: { open: [A, B], active: A } })
  render(panel())
  await waitFor(() => expect(tabNames()).toEqual(['Mara’s family', 'Harbor timeline']))
  fireEvent.click(screen.getByRole('button', { name: 'New chat' }))
  expect(selectedTab()).toHaveTextContent('New chat')
  fireEvent.click(screen.getByRole('tab', { name: 'Harbor timeline' }))
  fireEvent.click(screen.getByRole('button', { name: 'Close Harbor timeline' }))
  await waitFor(() => expect(tabNames()).toEqual(['Mara’s family', 'New chat']))
  expect(selectedTab()).toHaveTextContent('New chat')
  fireEvent.click(screen.getByRole('button', { name: 'Close New chat' }))
  await waitFor(() => expect(tabNames()).toEqual(['Mara’s family']))
  expect(selectedTab()).toHaveTextContent('Mara’s family')
})

it('closing a tab with waiting changes asks first; Reject them rejects that chat', async () => {
  const api = stub({ chats: summaries, threads, tabs: { open: [A, B], active: A } })
  render(panel({ reviewState: waitingOnA }))
  await waitFor(() => expect(tabNames()).toEqual(['Mara’s family', 'Harbor timeline']))
  await within(shownTab()).findByText('who are her parents')
  fireEvent.click(screen.getByRole('button', { name: 'Close Mara’s family' }))
  const prompt = screen.getByRole('alertdialog')
  expect(prompt).toHaveTextContent(
    'This chat has changes waiting for review. Keep them waiting, or reject them?'
  )
  expect(tabNames()).toEqual(['Mara’s family', 'Harbor timeline'])
  fireEvent.click(within(prompt).getByRole('button', { name: 'Reject them' }))
  await waitFor(() => expect(tabNames()).toEqual(['Harbor timeline']))
  expect(api.rejectChatChanges).toHaveBeenCalledWith('/p', A)
  expect(screen.queryByRole('alertdialog')).toBeNull()
})

it('Reject them stops the reply and waits for it before rejecting', async () => {
  const api = stub({ chats: summaries, threads, tabs: { open: [A, B], active: A } })
  render(panel({ reviewState: waitingOnA }))
  await waitFor(() => expect(tabNames()).toEqual(['Mara’s family', 'Harbor timeline']))
  await within(shownTab()).findByText('who are her parents')
  const req = await sendMessage(api, 'and her brother?')
  fire({ requestId: req.requestId, kind: 'delta', text: 'Ilan' })
  fireEvent.click(screen.getByRole('button', { name: 'Close Mara’s family' }))
  fireEvent.click(screen.getByRole('button', { name: 'Reject them' }))
  await waitFor(() => expect(api.cancelChat).toHaveBeenCalledWith(req.requestId))
  await act(async () => {
    await Promise.resolve()
  })
  // The reply hasn't stopped yet, so it could still suggest changes.
  expect(api.rejectChatChanges).not.toHaveBeenCalled()
  fire({ requestId: req.requestId, kind: 'done', stopped: true })
  await waitFor(() => expect(api.rejectChatChanges).toHaveBeenCalledWith('/p', A))
  await waitFor(() => expect(tabNames()).toEqual(['Harbor timeline']))
})

it('Keep waiting closes without rejecting; Cancel keeps the tab', async () => {
  const api = stub({ chats: summaries, threads, tabs: { open: [A, B], active: A } })
  render(panel({ reviewState: waitingOnA }))
  await waitFor(() => expect(tabNames()).toEqual(['Mara’s family', 'Harbor timeline']))
  await within(shownTab()).findByText('who are her parents')
  fireEvent.click(screen.getByRole('button', { name: 'Close Mara’s family' }))
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(screen.queryByRole('alertdialog')).toBeNull()
  expect(tabNames()).toEqual(['Mara’s family', 'Harbor timeline'])
  fireEvent.click(screen.getByRole('button', { name: 'Close Mara’s family' }))
  fireEvent.click(screen.getByRole('button', { name: 'Keep waiting' }))
  await waitFor(() => expect(tabNames()).toEqual(['Harbor timeline']))
  expect(api.rejectChatChanges).not.toHaveBeenCalled()
})

it('closing a tab with nothing waiting does not ask', async () => {
  stub({ chats: summaries, threads, tabs: { open: [A, B], active: A } })
  render(panel({ reviewState: waitingOnA }))
  await waitFor(() => expect(tabNames()).toEqual(['Mara’s family', 'Harbor timeline']))
  fireEvent.click(screen.getByRole('button', { name: 'Close Harbor timeline' }))
  await waitFor(() => expect(tabNames()).toEqual(['Mara’s family']))
  expect(screen.queryByRole('alertdialog')).toBeNull()
})

it('closing a replying tab stops its reply', async () => {
  const api = stub({ chats: summaries, threads, tabs: { open: [A, B], active: B } })
  render(panel())
  await waitFor(() => expect(tabNames()).toEqual(['Mara’s family', 'Harbor timeline']))
  await within(shownTab()).findByText('when did the harbor flood')
  const req = await sendMessage(api, 'and after?')
  fire({ requestId: req.requestId, kind: 'delta', text: 'In spring' })
  fireEvent.click(screen.getByRole('button', { name: 'Close Harbor timeline' }))
  await waitFor(() => expect(api.cancelChat).toHaveBeenCalledWith(req.requestId))
  expect(tabNames()).toEqual(['Mara’s family'])
  // The stopped reply is saved before the tab goes.
  fire({ requestId: req.requestId, kind: 'done', stopped: true })
  await waitFor(() => {
    const last = api.saveChat.mock.calls.at(-1)![1] as ChatThread
    expect(last.messages.at(-1)).toMatchObject({ role: 'assistant', content: 'In spring' })
  })
  expect(within(shownTab()).getByText('who are her parents')).toBeInTheDocument()
})

it('a reply keeps running in a background tab and shows a dot', async () => {
  const api = stub({ chats: summaries, threads, tabs: { open: [A, B], active: B } })
  render(panel())
  await waitFor(() => expect(tabNames()).toEqual(['Mara’s family', 'Harbor timeline']))
  await within(shownTab()).findByText('when did the harbor flood')
  const req = await sendMessage(api, 'and after?')
  expect(await screen.findByLabelText('Replying')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('tab', { name: 'Mara’s family' }))
  fire({ requestId: req.requestId, kind: 'delta', text: 'In spring' })
  expect(screen.getByLabelText('Replying')).toBeInTheDocument()
  expect(api.cancelChat).not.toHaveBeenCalled()
  // Another tab can send while that reply runs.
  const other = await sendMessage(api, 'her mother?')
  expect(other.chatId).toBe(A)
  await waitFor(() => expect(screen.getAllByLabelText('Replying')).toHaveLength(2))
  fire({ requestId: req.requestId, kind: 'done', stopped: false })
  await waitFor(() => expect(screen.getAllByLabelText('Replying')).toHaveLength(1))
  fireEvent.click(screen.getByRole('tab', { name: 'Harbor timeline' }))
  expect(within(shownTab()).getByText('In spring')).toBeInTheDocument()
})

it('saves open tabs to the app settings, never to the project', async () => {
  const api = stub({ chats: summaries, threads, tabs: { open: [A], active: A } })
  render(panel())
  await waitFor(() => expect(tabNames()).toEqual(['Mara’s family']))
  fireEvent.click(screen.getByRole('button', { name: 'Chat history' }))
  fireEvent.click(screen.getByRole('button', { name: 'Harbor timeline' }))
  await waitFor(() =>
    expect(api.setChatTabs).toHaveBeenCalledWith('/p', { open: [A, B], active: B })
  )
  // An unsaved tab is not remembered.
  fireEvent.click(screen.getByRole('button', { name: 'New chat' }))
  await waitFor(() =>
    expect(api.setChatTabs).toHaveBeenLastCalledWith('/p', { open: [A, B], active: null })
  )
  expect(api.writeDoc).not.toHaveBeenCalled()
  expect(api.saveChat).not.toHaveBeenCalled()
})

it('history lists chats newest first, filters by title and opens a chat as a tab', async () => {
  stub({ chats: summaries, threads, tabs: { open: [A], active: A } })
  render(panel())
  await waitFor(() => expect(tabNames()).toEqual(['Mara’s family']))
  const toggle = screen.getByRole('button', { name: 'Chat history' })
  expect(toggle).toHaveAttribute('aria-expanded', 'false')
  fireEvent.click(toggle)
  expect(toggle).toHaveAttribute('aria-expanded', 'true')
  const list = screen.getByRole('list', { name: 'Chats' })
  expect(
    within(list)
      .getAllByRole('listitem')
      .map((li) => within(li).getAllByRole('button')[0].textContent)
  ).toEqual(['Harbor timeline', 'Mara’s family'])
  fireEvent.change(screen.getByLabelText('Search chats'), { target: { value: 'HARBOR' } })
  expect(within(list).getAllByRole('listitem')).toHaveLength(1)
  fireEvent.click(within(list).getByRole('button', { name: 'Harbor timeline' }))
  await waitFor(() => expect(tabNames()).toEqual(['Mara’s family', 'Harbor timeline']))
  expect(selectedTab()).toHaveTextContent('Harbor timeline')
  expect(await within(shownTab()).findByText('when did the harbor flood')).toBeInTheDocument()
  expect(screen.queryByRole('list', { name: 'Chats' })).toBeNull()
  // A chat that's already open switches to its tab instead.
  fireEvent.click(screen.getByRole('button', { name: 'Chat history' }))
  fireEvent.click(screen.getByRole('button', { name: 'Mara’s family' }))
  await waitFor(() => expect(selectedTab()).toHaveTextContent('Mara’s family'))
  expect(tabNames()).toEqual(['Mara’s family', 'Harbor timeline'])
})

it('deleting from history asks, then removes the file and closes its tab', async () => {
  const api = stub({ chats: summaries, threads, tabs: { open: [A, B], active: A } })
  render(panel({ reviewState: waitingOnA }))
  await waitFor(() => expect(tabNames()).toEqual(['Mara’s family', 'Harbor timeline']))
  await within(shownTab()).findByText('who are her parents')
  fireEvent.click(screen.getByRole('button', { name: 'Chat history' }))
  fireEvent.click(screen.getByRole('button', { name: 'Delete Mara’s family' }))
  expect(
    screen.getByText('Delete this chat? Its changes waiting for review will be rejected.')
  ).toBeInTheDocument()
  expect(api.deleteChat).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
  await waitFor(() => expect(api.deleteChat).toHaveBeenCalledWith('/p', A))
  expect(api.rejectChatChanges).toHaveBeenCalledWith('/p', A)
  expect(api.rejectChatChanges.mock.invocationCallOrder[0]).toBeLessThan(
    api.deleteChat.mock.invocationCallOrder[0]
  )
  await waitFor(() => expect(tabNames()).toEqual(['Harbor timeline']))
  const list = screen.getByRole('list', { name: 'Chats' })
  await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(1))
  expect(within(list).queryByText('Mara’s family')).toBeNull()
  expect(api.setChatTabs).toHaveBeenLastCalledWith('/p', { open: [B], active: B })
})

it('deleting a chat with nothing waiting asks plainly and never rejects', async () => {
  const api = stub({ chats: summaries, threads, tabs: { open: [A], active: A } })
  render(panel())
  await waitFor(() => expect(tabNames()).toEqual(['Mara’s family']))
  fireEvent.click(screen.getByRole('button', { name: 'Chat history' }))
  fireEvent.click(screen.getByRole('button', { name: 'Delete Harbor timeline' }))
  expect(screen.getByText('Delete this chat?')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(screen.queryByText('Delete this chat?')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Delete Harbor timeline' }))
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
  await waitFor(() => expect(api.deleteChat).toHaveBeenCalledWith('/p', B))
  expect(api.rejectChatChanges).not.toHaveBeenCalled()
  expect(tabNames()).toEqual(['Mara’s family'])
})

it('deleting an open chat waits for its saves first', async () => {
  const api = stub({ chats: summaries, threads, tabs: { open: [B], active: B } })
  let finishSave: () => void = () => {}
  render(panel())
  await within(await screen.findByRole('tabpanel')).findByText('when did the harbor flood')
  api.saveChat.mockReturnValueOnce(new Promise<void>((r) => (finishSave = r)))
  await sendMessage(api, 'and after?')
  fireEvent.click(screen.getByRole('button', { name: 'Chat history' }))
  fireEvent.click(screen.getByRole('button', { name: 'Delete Harbor timeline' }))
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
  await waitFor(() => expect(api.cancelChat).toHaveBeenCalled())
  await act(async () => {})
  expect(api.deleteChat).not.toHaveBeenCalled()
  const req = api.startChat.mock.calls[0][0] as ChatRequest
  fire({ requestId: req.requestId, kind: 'done', stopped: true })
  await act(async () => finishSave())
  await waitFor(() => expect(api.deleteChat).toHaveBeenCalledWith('/p', B))
  expect(api.deleteChat.mock.invocationCallOrder[0]).toBeGreaterThan(
    api.saveChat.mock.invocationCallOrder.at(-1)!
  )
  await waitFor(() => expect(tabNames()).toEqual(['New chat']))
})

/** B is replying in the shown tab, and its next save waits for `finishSave`. */
async function replyingInB(api: Api): Promise<{ req: ChatRequest; finishSave: () => void }> {
  await within(await screen.findByRole('tabpanel')).findByText('when did the harbor flood')
  const req = await sendMessage(api, 'and after?')
  fire({ requestId: req.requestId, kind: 'delta', text: 'In spring' })
  let finishSave: () => void = () => {}
  api.saveChat.mockReturnValueOnce(new Promise<void>((r) => (finishSave = r)))
  return { req, finishSave: () => finishSave() }
}

it('a chat deleted right after its tab closes waits for that tab to finish saving', async () => {
  const api = stub({ chats: summaries, threads, tabs: { open: [A, B], active: B } })
  render(panel())
  const { req, finishSave } = await replyingInB(api)
  fireEvent.click(screen.getByRole('button', { name: 'Close Harbor timeline' }))
  await waitFor(() => expect(tabNames()).toEqual(['Mara’s family']))
  fireEvent.click(screen.getByRole('button', { name: 'Chat history' }))
  fireEvent.click(screen.getByRole('button', { name: 'Delete Harbor timeline' }))
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
  await act(async () => {})
  expect(api.deleteChat).not.toHaveBeenCalled()
  // The stopped reply saves, then the file goes.
  fire({ requestId: req.requestId, kind: 'done', stopped: true })
  await act(async () => finishSave())
  await waitFor(() => expect(api.deleteChat).toHaveBeenCalledWith('/p', B))
  expect(api.deleteChat.mock.invocationCallOrder[0]).toBeGreaterThan(
    api.saveChat.mock.invocationCallOrder.at(-1)!
  )
  const list = screen.getByRole('list', { name: 'Chats' })
  await waitFor(() => expect(within(list).queryByText('Harbor timeline')).toBeNull())
  await act(async () => {})
  expect(within(list).queryByText('Harbor timeline')).toBeNull()
})

it('a chat reopened right after its tab closes loads once that tab has saved', async () => {
  const api = stub({ chats: summaries, threads, tabs: { open: [A, B], active: B } })
  render(panel())
  const { req, finishSave } = await replyingInB(api)
  fireEvent.click(screen.getByRole('button', { name: 'Close Harbor timeline' }))
  await waitFor(() => expect(tabNames()).toEqual(['Mara’s family']))
  const loads = api.loadChat.mock.calls.length
  fireEvent.click(screen.getByRole('button', { name: 'Chat history' }))
  fireEvent.click(screen.getByRole('button', { name: 'Harbor timeline' }))
  await act(async () => {})
  expect(tabNames()).toEqual(['Mara’s family'])
  expect(api.loadChat).toHaveBeenCalledTimes(loads)
  fire({ requestId: req.requestId, kind: 'done', stopped: true })
  await act(async () => finishSave())
  await waitFor(() => expect(tabNames()).toEqual(['Mara’s family', 'Harbor timeline']))
  expect(api.loadChat).toHaveBeenCalledTimes(loads + 1)
  expect(api.loadChat.mock.invocationCallOrder.at(-1)!).toBeGreaterThan(
    api.saveChat.mock.invocationCallOrder.at(-1)!
  )
})

it('closing a background tab with waiting changes shows it before asking', async () => {
  stub({ chats: summaries, threads, tabs: { open: [A, B], active: B } })
  render(panel({ reviewState: waitingOnA }))
  await waitFor(() => expect(tabNames()).toEqual(['Mara’s family', 'Harbor timeline']))
  fireEvent.click(screen.getByRole('button', { name: 'Close Mara’s family' }))
  expect(screen.getByRole('alertdialog')).toBeInTheDocument()
  expect(selectedTab()).toHaveTextContent('Mara’s family')
})

it('Brainstorm opens the session form in a new tab', async () => {
  const api = stub({ chats: summaries, threads })
  render(panel())
  await waitFor(() => expect(tabNames()).toEqual(['Harbor timeline']))
  await waitFor(() => expect(screen.getByLabelText('Model')).toHaveValue('openai:gpt-a'))
  fireEvent.click(screen.getByRole('button', { name: 'Start a brainstorm session' }))
  expect(tabNames()).toEqual(['Harbor timeline', 'New chat'])
  expect(selectedTab()).toHaveTextContent('New chat')
  expect(
    within(shownTab()).getByRole('form', { name: 'Start a brainstorm session' })
  ).toBeInTheDocument()
  expect(within(shownTab()).queryByText('when did the harbor flood')).toBeNull()
  expect(api.startChat).not.toHaveBeenCalled()
})

it('Brainstorm stays available while another tab replies', async () => {
  const api = stub({ chats: summaries, threads })
  render(panel())
  await within(await screen.findByRole('tabpanel')).findByText('when did the harbor flood')
  await sendMessage(api, 'more')
  expect(screen.getByRole('button', { name: 'Start a brainstorm session' })).toBeEnabled()
  expect(screen.getByRole('button', { name: 'New chat' })).toBeEnabled()
})

it('Brainstorm is disabled when no model is chosen', async () => {
  stub({ status: status({ model: null }) })
  render(panel())
  await waitFor(() => expect(screen.getByLabelText('Model')).toHaveValue(''))
  expect(screen.getByRole('button', { name: 'Start a brainstorm session' })).toBeDisabled()
})

it('tabs follow the tab pattern and arrow keys move between them', async () => {
  stub({ chats: summaries, threads, tabs: { open: [A, B], active: A } })
  render(panel())
  await waitFor(() => expect(tabNames()).toEqual(['Mara’s family', 'Harbor timeline']))
  const [first, second] = screen.getAllByRole('tab')
  expect(first).toHaveAttribute('aria-selected', 'true')
  expect(second).toHaveAttribute('aria-selected', 'false')
  expect(first).toHaveAttribute('aria-controls', shownTab().id)
  fireEvent.keyDown(first, { key: 'ArrowRight' })
  expect(screen.getByRole('tab', { name: 'Harbor timeline' })).toHaveAttribute(
    'aria-selected',
    'true'
  )
  expect(screen.getByRole('tab', { name: 'Harbor timeline' })).toHaveFocus()
})

it('passes the review state and Review through to the tab', async () => {
  stub({ chats: [summary(threadA)], threads })
  const onOpenReview = vi.fn()
  render(panel({ reviewState: waitingOnA, onOpenReview }))
  expect(await screen.findByText('2 waiting')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Review' }))
  expect(onOpenReview).toHaveBeenCalledWith('canon/mara.md')
})
