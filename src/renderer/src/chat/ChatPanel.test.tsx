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
import type { ReviewState } from '../../../shared/reviews'

// Per-thread behaviour is tested in ChatTab.test.tsx; this covers the header around one tab.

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

let emit: ((e: ChatEvent) => void) | null = null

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
    onChatEvent: vi.fn((handler: (e: ChatEvent) => void) => {
      emit = handler
      return () => {
        if (emit === handler) emit = null
      }
    }),
    onReviewEvent: vi.fn(() => () => {})
  }
  ;(window as unknown as { canonball: object }).canonball = api
  return api
}

afterEach(() => {
  cleanup()
  emit = null
  vi.restoreAllMocks()
})

async function sendMessage(api: Api, text: string): Promise<ChatRequest> {
  const box = await screen.findByLabelText('Message')
  await waitFor(() => expect(screen.getByLabelText('Model')).toHaveValue('openai:gpt-a'))
  fireEvent.change(box, { target: { value: text } })
  fireEvent.keyDown(box, { key: 'Enter' })
  await waitFor(() => expect(api.startChat).toHaveBeenCalledTimes(1))
  return api.startChat.mock.calls[0][0] as ChatRequest
}

const fire = (e: ChatEvent): void => {
  act(() => emit!(e))
}

const panel = (over: Partial<React.ComponentProps<typeof ChatPanel>> = {}): React.JSX.Element => (
  <ChatPanel root="/p" aiVersion={0} onOpenSettings={vi.fn()} {...over} />
)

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

const older: ChatThread = {
  version: 1,
  id: '11111111-1111-4111-8111-111111111111',
  title: 'Older chat',
  createdAt: '2026-10-01T00:00:00.000Z',
  updatedAt: '2026-10-01T00:00:00.000Z',
  messages: [
    { role: 'user', content: 'old question', at: '2026-10-01T00:00:00.000Z' },
    {
      role: 'assistant',
      content: 'I updated her note.',
      at: '2026-10-01T00:00:01.000Z',
      changes: [{ relPath: 'canon/mara.md', kind: 'edit', status: 'pending' }]
    }
  ]
}
const newest: ChatThread = {
  version: 1,
  id: '22222222-2222-4222-8222-222222222222',
  title: 'Newest chat',
  createdAt: '2026-10-02T00:00:00.000Z',
  updatedAt: '2026-10-02T00:00:00.000Z',
  messages: [{ role: 'user', content: 'new question', at: '2026-10-02T00:00:00.000Z' }]
}
const summaries: ChatSummary[] = [newest, older].map(({ id, title, updatedAt }) => ({
  id,
  title,
  updatedAt
}))
const threads = { [older.id]: older, [newest.id]: newest }

it('opens the newest saved chat, and choosing a thread loads it', async () => {
  const api = stub({ chats: summaries, threads })
  render(panel())
  expect(
    await within(await screen.findByRole('log')).findByText('new question')
  ).toBeInTheDocument()
  expect(api.loadChat).toHaveBeenCalledWith(newest.id)
  const chat = screen.getByLabelText('Chat')
  expect(chat).toHaveValue(newest.id)
  expect(
    within(chat)
      .getAllByRole('option')
      .map((o) => o.textContent)
  ).toEqual(['Newest chat', 'Older chat', 'New chat'])
  fireEvent.change(chat, { target: { value: older.id } })
  expect(await within(screen.getByRole('log')).findByText('old question')).toBeInTheDocument()
  expect(chat).toHaveValue(older.id)
  fireEvent.change(chat, { target: { value: '' } })
  await waitFor(() =>
    expect(within(screen.getByRole('log')).queryByText('old question')).toBeNull()
  )
  expect(chat).toHaveValue('')
  expect(api.saveChat).not.toHaveBeenCalled()
})

it('a new chat joins the picker once saved', async () => {
  const api = stub()
  render(panel())
  await sendMessage(api, 'Who is the villain?')
  await waitFor(() => expect(api.saveChat).toHaveBeenCalledTimes(1))
  const id = (api.saveChat.mock.calls[0][1] as ChatThread).id
  const chat = screen.getByLabelText('Chat')
  await waitFor(() => expect(chat).toHaveValue(id))
  expect(within(chat).getByRole('option', { name: 'Who is the villain?' })).toBeInTheDocument()
})

it('switching threads and Brainstorm are disabled while streaming', async () => {
  const api = stub({ chats: summaries, threads })
  render(panel())
  await screen.findByText('new question')
  const req = await sendMessage(api, 'more')
  expect(screen.getByLabelText('Chat')).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Start a brainstorm session' })).toBeDisabled()
  fire({ requestId: req.requestId, kind: 'delta', text: 'Hello' })
  fire({ requestId: req.requestId, kind: 'done', stopped: false })
  expect(screen.getByLabelText('Chat')).toBeEnabled()
  expect(screen.getByRole('button', { name: 'Start a brainstorm session' })).toBeEnabled()
})

it('Brainstorm is disabled when no model is chosen', async () => {
  stub({ status: status({ model: null }) })
  render(panel())
  await waitFor(() => expect(screen.getByLabelText('Model')).toHaveValue(''))
  expect(screen.getByRole('button', { name: 'Start a brainstorm session' })).toBeDisabled()
})

it('Brainstorm opens the session form over the current thread', async () => {
  const api = stub({ chats: summaries, threads })
  render(panel())
  await screen.findByText('new question')
  await waitFor(() => expect(screen.getByLabelText('Model')).toHaveValue('openai:gpt-a'))
  fireEvent.click(screen.getByRole('button', { name: 'Start a brainstorm session' }))
  expect(
    await screen.findByRole('form', { name: 'Start a brainstorm session' })
  ).toBeInTheDocument()
  expect(await screen.findByText('new question')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(screen.queryByRole('form')).toBeNull()
  expect(screen.getByLabelText('Message')).toBeInTheDocument()
  expect(api.startChat).not.toHaveBeenCalled()
})

it('picking another thread closes the form', async () => {
  stub({ chats: summaries, threads })
  render(panel())
  await screen.findByText('new question')
  await waitFor(() => expect(screen.getByLabelText('Model')).toHaveValue('openai:gpt-a'))
  fireEvent.click(screen.getByRole('button', { name: 'Start a brainstorm session' }))
  await screen.findByRole('form', { name: 'Start a brainstorm session' })
  fireEvent.change(screen.getByLabelText('Chat'), { target: { value: older.id } })
  expect(await screen.findByText('old question')).toBeInTheDocument()
  expect(screen.queryByRole('form')).toBeNull()
  expect(screen.getByLabelText('Message')).toBeInTheDocument()
})

it('passes the review state and Review through to the tab', async () => {
  stub({ chats: [summaries[1]], threads })
  const onOpenReview = vi.fn()
  const reviewState: ReviewState = {
    reviews: [
      {
        relPath: 'canon/mara.md',
        kind: 'edit',
        version: 1,
        waiting: 2,
        waitingByChat: { [older.id]: 2 }
      }
    ],
    undoable: []
  }
  render(panel({ reviewState, onOpenReview }))
  expect(await screen.findByText('2 waiting')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Review' }))
  expect(onOpenReview).toHaveBeenCalledWith('canon/mara.md')
})
