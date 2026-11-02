// @vitest-environment jsdom
import { createRef } from 'react'
import { afterEach, beforeEach, expect, it, vi, type Mock } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { ChatTab, type ChatTabHandle, type ChatTabProps } from './ChatTab'
import { flushAll } from '../editor/saveRegistry'
import {
  CHAT_ID_RE,
  END_SESSION_MESSAGE,
  type ChatEvent,
  type ChatRequest,
  type ChatThread
} from '../../../shared/ai'
import type { FileChange } from '../../../shared/changes'
import type { ReviewEvent, ReviewState } from '../../../shared/reviews'

vi.mock('../editor/saveRegistry', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../editor/saveRegistry')>()),
  flushAll: vi.fn()
}))

beforeEach(() => {
  vi.mocked(flushAll).mockReset().mockResolvedValue(undefined)
})

let emit: ((e: ChatEvent) => void) | null = null
let emitReview: ((e: ReviewEvent) => void) | null = null

type Api = Record<
  | 'startChat'
  | 'cancelChat'
  | 'loadChat'
  | 'saveChat'
  | 'undoAccept'
  | 'onChatEvent'
  | 'onReviewEvent',
  Mock
>

function stub(threads: Record<string, ChatThread> = {}): Api {
  const api: Api = {
    startChat: vi.fn().mockResolvedValue(undefined),
    cancelChat: vi.fn().mockResolvedValue(undefined),
    loadChat: vi.fn(async (id: string) => {
      const t = threads[id]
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
    onReviewEvent: vi.fn((handler: (e: ReviewEvent) => void) => {
      emitReview = handler
      return () => {
        if (emitReview === handler) emitReview = null
      }
    })
  }
  ;(window as unknown as { canonball: object }).canonball = api
  return api
}

afterEach(() => {
  cleanup()
  emit = null
  emitReview = null
  vi.restoreAllMocks()
})

const EMPTY: ReviewState = { reviews: [], undoable: [] }

function props(over: Partial<ChatTabProps> = {}): ChatTabProps {
  return {
    root: '/p',
    chatId: null,
    active: true,
    chosen: { provider: 'openai', model: 'gpt-a' },
    connected: true,
    startSession: false,
    reviewState: EMPTY,
    onSaved: vi.fn(),
    onBusyChange: vi.fn(),
    onOpenSettings: vi.fn(),
    onOpenReview: vi.fn(),
    ...over
  }
}

function renderTab(over: Partial<ChatTabProps> = {}): {
  p: ChatTabProps
  ref: React.RefObject<ChatTabHandle | null>
  rerender(next: Partial<ChatTabProps>): void
  unmount(): void
} {
  const p = props(over)
  const ref = createRef<ChatTabHandle>()
  const r = render(<ChatTab ref={ref} {...p} />)
  return {
    p,
    ref,
    rerender: (next) => r.rerender(<ChatTab ref={ref} {...p} {...next} />),
    unmount: r.unmount
  }
}

/** Moves Date.now forward, past the guard that ignores a Stop click right after Send. */
function laterBy(ms: number): void {
  const t = Date.now() + ms
  vi.spyOn(Date, 'now').mockReturnValue(t)
}

function savedThreads(api: Api): ChatThread[] {
  return api.saveChat.mock.calls.map((c) => c[1] as ChatThread)
}

async function sendMessage(api: Api, text: string, nth = 1): Promise<ChatRequest> {
  const box = await screen.findByLabelText('Message')
  await waitFor(() => expect(box).toBeEnabled())
  fireEvent.change(box, { target: { value: text } })
  await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled())
  fireEvent.keyDown(box, { key: 'Enter' })
  await waitFor(() => expect(api.startChat).toHaveBeenCalledTimes(nth))
  return api.startChat.mock.calls[nth - 1][0] as ChatRequest
}

const fire = (e: ChatEvent): void => {
  act(() => emit!(e))
}
const fireReview = (e: ReviewEvent): void => {
  act(() => emitReview!(e))
}

it('streams a reply into the conversation', async () => {
  const api = stub()
  const { p } = renderTab()
  const req = await sendMessage(api, 'Who is   the villain?')
  await waitFor(() => expect(api.saveChat).toHaveBeenCalledTimes(1))
  const first = savedThreads(api)[0]
  expect(api.saveChat.mock.calls[0][0]).toBe('/p')
  expect(first.title).toBe('Who is the villain?')
  expect(first.messages).toEqual([
    { role: 'user', content: 'Who is   the villain?', at: expect.any(String) }
  ])
  expect(req.model).toEqual({ provider: 'openai', model: 'gpt-a' })
  expect(req.messages).toEqual([{ role: 'user', content: 'Who is   the villain?' }])
  expect(screen.getByLabelText('Message')).toHaveValue('')
  fire({ requestId: req.requestId, kind: 'delta', text: 'Hel' })
  fire({ requestId: req.requestId, kind: 'delta', text: 'lo' })
  fire({ requestId: req.requestId, kind: 'done', stopped: false })
  expect(within(screen.getByRole('log')).getByText('Hello')).toBeInTheDocument()
  await waitFor(() => expect(api.saveChat).toHaveBeenCalledTimes(2))
  const second = savedThreads(api)[1]
  expect(second.id).toBe(first.id)
  expect(second.messages).toHaveLength(2)
  expect(second.messages[1]).toMatchObject({
    role: 'assistant',
    content: 'Hello',
    model: { provider: 'openai', model: 'gpt-a' }
  })
  expect(screen.getByRole('button', { name: 'Send' })).toBeInTheDocument()
  expect(p.onSaved).toHaveBeenLastCalledWith({
    id: first.id,
    title: 'Who is the villain?',
    updatedAt: second.updatedAt
  })
})

it('sends the chat id with the request', async () => {
  const api = stub()
  renderTab()
  const req = await sendMessage(api, 'hi')
  expect(api.startChat).toHaveBeenCalledWith(
    expect.objectContaining({ chatId: expect.stringMatching(CHAT_ID_RE) })
  )
  await waitFor(() => expect(api.saveChat).toHaveBeenCalledTimes(1))
  expect(req.chatId).toBe(savedThreads(api)[0].id)
})

it('flushes the writer’s typing before sending', async () => {
  const api = stub()
  const order: string[] = []
  vi.mocked(flushAll).mockImplementation(async () => {
    order.push('flush')
  })
  api.startChat.mockImplementation(async () => {
    order.push('start')
  })
  renderTab()
  await sendMessage(api, 'hi')
  expect(order).toEqual(['flush', 'start'])
})

it('does not send when the writer’s typing cannot be saved', async () => {
  const api = stub()
  vi.mocked(flushAll).mockRejectedValue(new Error('disk full'))
  renderTab()
  const box = await screen.findByLabelText('Message')
  fireEvent.change(box, { target: { value: 'hi' } })
  fireEvent.keyDown(box, { key: 'Enter' })
  expect(await screen.findByRole('alert')).toHaveTextContent(
    "Couldn't save your own changes first: disk full"
  )
  expect(api.startChat).not.toHaveBeenCalled()
  expect(api.saveChat).not.toHaveBeenCalled()
  expect(box).toHaveValue('hi')
  expect(within(screen.getByRole('log')).queryByText('hi')).toBeNull()
  expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled()
  vi.mocked(flushAll).mockResolvedValue(undefined)
  fireEvent.keyDown(box, { key: 'Enter' })
  await waitFor(() => expect(api.startChat).toHaveBeenCalledTimes(1))
  expect(screen.queryByRole('alert')).toBeNull()
  expect(box).toHaveValue('')
})

it('a session start whose typing cannot be saved keeps the form and its goal', async () => {
  const api = stub()
  vi.mocked(flushAll).mockRejectedValue(new Error('disk full'))
  renderTab({ startSession: true })
  const form = await screen.findByRole('form', { name: 'Start a brainstorm session' })
  const goal = within(form).getByLabelText('What do you want to figure out?')
  fireEvent.change(goal, { target: { value: 'the ship' } })
  fireEvent.click(within(form).getByRole('button', { name: 'Start session' }))
  expect(await screen.findByRole('alert')).toHaveTextContent(
    "Couldn't save your own changes first: disk full"
  )
  expect(screen.getByRole('form', { name: 'Start a brainstorm session' })).toBeInTheDocument()
  expect(goal).toHaveValue('the ship')
  expect(api.startChat).not.toHaveBeenCalled()
  expect(api.saveChat).not.toHaveBeenCalled()
})

it('reports busy changes', async () => {
  const api = stub()
  const { p } = renderTab()
  const req = await sendMessage(api, 'hi')
  expect(p.onBusyChange).toHaveBeenLastCalledWith(true)
  fire({ requestId: req.requestId, kind: 'delta', text: 'Hello' })
  fire({ requestId: req.requestId, kind: 'done', stopped: false })
  expect(p.onBusyChange).toHaveBeenLastCalledWith(false)
})

it('keeps streaming while hidden', async () => {
  const api = stub()
  const { rerender } = renderTab()
  const req = await sendMessage(api, 'hi')
  rerender({ active: false })
  expect(screen.getByRole('log', { hidden: true }).closest('.cb-chat-tab')).not.toBeVisible()
  fire({ requestId: req.requestId, kind: 'delta', text: 'Behind the scenes' })
  fire({ requestId: req.requestId, kind: 'done', stopped: false })
  rerender({ active: true })
  expect(screen.getByText('Behind the scenes')).toBeVisible()
  await waitFor(() => expect(api.saveChat).toHaveBeenCalledTimes(2))
  expect(savedThreads(api)[1].messages.at(-1)?.content).toBe('Behind the scenes')
})

it('ignores events for other requests', async () => {
  const api = stub()
  renderTab()
  const req = await sendMessage(api, 'hi')
  fire({ requestId: 'other', kind: 'delta', text: 'WRONG' })
  fire({ requestId: 'other', kind: 'done', stopped: false })
  expect(screen.queryByText(/WRONG/)).toBeNull()
  expect(screen.getByRole('button', { name: 'Stop' })).toBeInTheDocument()
  fire({ requestId: req.requestId, kind: 'delta', text: 'right' })
  fire({ requestId: req.requestId, kind: 'done', stopped: false })
  expect(screen.getByText('right')).toBeInTheDocument()
})

it('stop keeps the partial reply and saves it', async () => {
  const api = stub()
  renderTab()
  const req = await sendMessage(api, 'hi')
  fire({ requestId: req.requestId, kind: 'delta', text: 'Partial ans' })
  expect(screen.getByLabelText('Message')).toHaveAttribute('readonly')
  laterBy(1000)
  fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
  expect(api.cancelChat).toHaveBeenCalledWith(req.requestId)
  fire({ requestId: req.requestId, kind: 'done', stopped: true })
  expect(screen.getByText('Partial ans')).toBeInTheDocument()
  await waitFor(() => expect(api.saveChat).toHaveBeenCalledTimes(2))
  expect(savedThreads(api)[1].messages.map((m) => m.content)).toEqual(['hi', 'Partial ans'])
  expect(screen.getByLabelText('Message')).not.toHaveAttribute('readonly')
  expect(screen.getByRole('button', { name: 'Send' })).toBeInTheDocument()
  expect(screen.queryByRole('alert')).toBeNull()
})

it('a stopped empty reply is dropped without an alert', async () => {
  const api = stub()
  renderTab()
  const req = await sendMessage(api, 'hi')
  fire({ requestId: req.requestId, kind: 'done', stopped: true })
  await waitFor(() => expect(api.saveChat).toHaveBeenCalledTimes(2))
  expect(savedThreads(api)[1].messages.map((m) => m.role)).toEqual(['user'])
  expect(screen.queryByRole('alert')).toBeNull()
})

it('says so when a reply finishes with no text', async () => {
  const api = stub()
  renderTab()
  const req = await sendMessage(api, 'hi')
  fire({ requestId: req.requestId, kind: 'done', stopped: false })
  expect(screen.getByRole('alert')).toHaveTextContent(
    'No reply came back. Try again or pick another model.'
  )
  await waitFor(() => expect(api.saveChat).toHaveBeenCalledTimes(2))
  expect(savedThreads(api)[1].messages.map((m) => m.role)).toEqual(['user'])
})

it('a Stop click right after Send does not cancel the reply', async () => {
  const api = stub()
  renderTab()
  const box = await screen.findByLabelText('Message')
  fireEvent.change(box, { target: { value: 'hi' } })
  const sendButton = screen.getByRole('button', { name: 'Send' })
  const t0 = Date.now()
  const now = vi.spyOn(Date, 'now').mockReturnValue(t0)
  fireEvent.click(sendButton)
  await waitFor(() => expect(api.startChat).toHaveBeenCalledTimes(1))
  const stopButton = screen.getByRole('button', { name: 'Stop' })
  expect(stopButton).not.toBe(sendButton)
  now.mockReturnValue(t0 + 250)
  fireEvent.click(stopButton)
  expect(api.cancelChat).not.toHaveBeenCalled()
  now.mockReturnValue(t0 + 301)
  fireEvent.click(stopButton)
  const req = api.startChat.mock.calls[0][0] as ChatRequest
  expect(api.cancelChat).toHaveBeenCalledWith(req.requestId)
})

it('keeps focus in the composer across a reply, and Enter cannot send while streaming', async () => {
  const api = stub()
  renderTab()
  const box = await screen.findByLabelText('Message')
  box.focus()
  const req = await sendMessage(api, 'hi')
  expect(box).not.toBeDisabled()
  expect(box).toHaveAttribute('aria-busy', 'true')
  expect(box).toHaveFocus()
  fireEvent.change(box, { target: { value: 'again' } })
  fireEvent.keyDown(box, { key: 'Enter' })
  expect(api.startChat).toHaveBeenCalledTimes(1)
  fire({ requestId: req.requestId, kind: 'delta', text: 'Hello' })
  fire({ requestId: req.requestId, kind: 'done', stopped: false })
  expect(box).toHaveFocus()
  expect(box).not.toHaveAttribute('readonly')
  expect(box).toHaveAttribute('aria-busy', 'false')
})

it('shows provider errors and drops an empty reply', async () => {
  const api = stub()
  renderTab()
  const req = await sendMessage(api, 'hi')
  fire({
    requestId: req.requestId,
    kind: 'error',
    message: 'OpenAI is busy or rate-limiting requests. Try again in a moment.'
  })
  expect(screen.getByRole('alert')).toHaveTextContent(
    'OpenAI is busy or rate-limiting requests. Try again in a moment.'
  )
  await waitFor(() => expect(api.saveChat).toHaveBeenCalledTimes(2))
  expect(savedThreads(api)[1].messages).toHaveLength(1)
  expect(savedThreads(api)[1].messages[0].role).toBe('user')
  expect(screen.getByLabelText('Message')).toBeEnabled()
})

it('keeps a partial reply when the provider fails mid-stream', async () => {
  const api = stub()
  renderTab()
  const req = await sendMessage(api, 'hi')
  fire({ requestId: req.requestId, kind: 'delta', text: 'Half' })
  fire({ requestId: req.requestId, kind: 'error', message: 'Couldn’t reach OpenAI.' })
  await waitFor(() => expect(api.saveChat).toHaveBeenCalledTimes(2))
  expect(savedThreads(api)[1].messages.map((m) => m.content)).toEqual(['hi', 'Half'])
  expect(screen.getByRole('alert')).toHaveTextContent('Couldn’t reach OpenAI.')
})

it('shows a save failure without crashing', async () => {
  const api = stub()
  api.saveChat.mockRejectedValue(new Error('Chat file is unreadable'))
  const { p } = renderTab()
  await sendMessage(api, 'hi')
  expect(await screen.findByRole('alert')).toHaveTextContent('Chat file is unreadable')
  expect(screen.getByText('hi')).toBeInTheDocument()
  expect(p.onSaved).not.toHaveBeenCalled()
})

it('Shift+Enter adds a line instead of sending', async () => {
  const api = stub()
  renderTab()
  const box = await screen.findByLabelText('Message')
  fireEvent.change(box, { target: { value: 'line one' } })
  const ev = fireEvent.keyDown(box, { key: 'Enter', shiftKey: true })
  expect(ev).toBe(true)
  expect(api.startChat).not.toHaveBeenCalled()
  expect(api.saveChat).not.toHaveBeenCalled()
  expect(box).toHaveValue('line one')
})

it('cannot send without a model', async () => {
  stub()
  renderTab({ chosen: null })
  fireEvent.change(await screen.findByLabelText('Message'), { target: { value: 'hi' } })
  expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
})

it('prompts to add a connection when none is configured', async () => {
  stub()
  const { p } = renderTab({ connected: false, chosen: null })
  expect(
    await screen.findByText('Add an AI connection in Settings to start chatting.')
  ).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Open Settings' }))
  expect(p.onOpenSettings).toHaveBeenCalledTimes(1)
})

const saved: ChatThread = {
  version: 1,
  id: '22222222-2222-4222-8222-222222222222',
  title: 'Newest chat',
  createdAt: '2026-10-02T00:00:00.000Z',
  updatedAt: '2026-10-02T00:00:00.000Z',
  messages: [
    { role: 'user', content: 'new question', at: '2026-10-02T00:00:00.000Z' },
    {
      role: 'assistant',
      content: 'A **bold** answer',
      at: '2026-10-02T00:00:01.000Z',
      model: { provider: 'openai', model: 'gpt-a' }
    }
  ]
}

it('loads its chat on mount', async () => {
  const api = stub({ [saved.id]: saved })
  const { ref } = renderTab({ chatId: saved.id })
  const log = await screen.findByRole('log')
  expect(await within(log).findByText('new question')).toBeInTheDocument()
  expect(within(log).getByText('bold').tagName).toBe('STRONG')
  expect(api.loadChat).toHaveBeenCalledWith(saved.id)
  expect(ref.current?.chatId()).toBe(saved.id)
  expect(api.saveChat).not.toHaveBeenCalled()
})

it('shows a load failure', async () => {
  stub()
  renderTab({ chatId: saved.id })
  expect(await screen.findByRole('alert')).toHaveTextContent('Chat not found')
})

it('continues a loaded thread with its full history', async () => {
  const api = stub({ [saved.id]: saved })
  renderTab({ chatId: saved.id })
  await screen.findByText('new question')
  const req = await sendMessage(api, 'follow up')
  expect(req.chatId).toBe(saved.id)
  expect(req.messages).toEqual([
    { role: 'user', content: 'new question' },
    { role: 'assistant', content: 'A **bold** answer' },
    { role: 'user', content: 'follow up' }
  ])
  await waitFor(() => expect(api.saveChat).toHaveBeenCalledTimes(1))
  expect(savedThreads(api)[0]).toMatchObject({ id: saved.id, title: 'Newest chat' })
})

it('cancels an active request on unmount', async () => {
  const api = stub()
  const { unmount } = renderTab()
  const req = await sendMessage(api, 'hi')
  unmount()
  expect(api.cancelChat).toHaveBeenCalledWith(req.requestId)
})

it('stop() on the handle cancels at once', async () => {
  const api = stub()
  const { ref } = renderTab()
  const req = await sendMessage(api, 'hi')
  act(() => ref.current!.stop())
  expect(api.cancelChat).toHaveBeenCalledWith(req.requestId)
})

it('settle() stops the reply and waits for its save', async () => {
  const api = stub()
  const { ref } = renderTab()
  const req = await sendMessage(api, 'hi')
  fire({ requestId: req.requestId, kind: 'delta', text: 'Partial' })
  let finishSave!: () => void
  api.saveChat.mockReturnValueOnce(new Promise<void>((r) => (finishSave = r)))
  let settled = false
  let settling!: Promise<void>
  act(() => {
    settling = ref.current!.settle().then(() => {
      settled = true
    })
  })
  expect(api.cancelChat).toHaveBeenCalledWith(req.requestId)
  fire({ requestId: req.requestId, kind: 'done', stopped: true })
  await waitFor(() => expect(api.saveChat).toHaveBeenCalledTimes(2))
  await act(async () => {
    await Promise.resolve()
  })
  expect(settled).toBe(false)
  await act(async () => {
    finishSave()
    await settling
  })
  expect(settled).toBe(true)
  expect(savedThreads(api)[1].messages.map((m) => m.content)).toEqual(['hi', 'Partial'])
})

it('settle() finishes the reply itself when main never confirms the cancel', async () => {
  const api = stub()
  const { ref } = renderTab()
  const req = await sendMessage(api, 'hi')
  fire({ requestId: req.requestId, kind: 'delta', text: 'Partial' })
  vi.useFakeTimers()
  try {
    let settled = false
    act(() => {
      void ref.current!.settle().then(() => {
        settled = true
      })
    })
    expect(api.cancelChat).toHaveBeenCalledWith(req.requestId)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1999)
    })
    expect(settled).toBe(false)
    expect(screen.getByRole('button', { name: 'Stop' })).toBeInTheDocument()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1)
    })
    expect(settled).toBe(true)
    expect(api.saveChat).toHaveBeenCalledTimes(2)
    expect(savedThreads(api)[1].messages.map((m) => m.content)).toEqual(['hi', 'Partial'])
    expect(screen.getByRole('button', { name: 'Send' })).toBeInTheDocument()
    // A late confirmation from main changes nothing.
    fire({ requestId: req.requestId, kind: 'done', stopped: true })
    expect(api.saveChat).toHaveBeenCalledTimes(2)
  } finally {
    vi.useRealTimers()
  }
})

it('settle() resolves at once when idle', async () => {
  stub()
  const { ref } = renderTab()
  await screen.findByLabelText('Message')
  await act(async () => {
    await ref.current!.settle()
  })
})

const REVIEW = 'review-1'

const change = (over: Partial<FileChange> = {}): FileChange => ({
  relPath: 'canon/mara.md',
  kind: 'edit',
  status: 'pending',
  reviewId: REVIEW,
  ...over
})

/** Sends a message and streams a reply that carries one change. */
async function replyWithChange(api: Api): Promise<ChatRequest> {
  const req = await sendMessage(api, 'update Mara')
  fire({ requestId: req.requestId, kind: 'delta', text: 'I added Ilan.' })
  fire({ requestId: req.requestId, kind: 'change', change: change() })
  fire({ requestId: req.requestId, kind: 'done', stopped: false })
  await waitFor(() => expect(api.saveChat).toHaveBeenCalledTimes(2))
  return req
}

const waiting = (chatId: string, n = 2): ReviewState => ({
  reviews: [
    {
      relPath: 'canon/mara.md',
      kind: 'edit',
      version: 1,
      waiting: n,
      waitingByChat: { [chatId]: n }
    }
  ],
  undoable: []
})

it('a change event shows the files changed box in the reply and is saved', async () => {
  const api = stub()
  const { rerender, p } = renderTab()
  const req = await replyWithChange(api)
  expect(savedThreads(api)[1].messages.at(-1)?.changes).toEqual([change()])
  rerender({ reviewState: waiting(req.chatId) })
  const reply = screen.getByText('I added Ilan.').closest('.cb-chat-reply') as HTMLElement
  expect(within(reply).getByText('1 file changed')).toBeInTheDocument()
  expect(within(reply).getByText('2 waiting')).toBeInTheDocument()
  fireEvent.click(within(reply).getByRole('button', { name: 'Review' }))
  expect(p.onOpenReview).toHaveBeenCalledWith('canon/mara.md')
})

it('a second change to the same file replaces the entry', async () => {
  const api = stub()
  renderTab()
  const req = await sendMessage(api, 'update Mara')
  fire({ requestId: req.requestId, kind: 'change', change: change() })
  fire({ requestId: req.requestId, kind: 'change', change: change({ kind: 'create' }) })
  fire({ requestId: req.requestId, kind: 'done', stopped: false })
  expect(screen.queryByRole('alert')).toBeNull()
  await waitFor(() => expect(api.saveChat).toHaveBeenCalledTimes(2))
  expect(savedThreads(api)[1].messages.at(-1)?.changes).toEqual([change({ kind: 'create' })])
})

it('hasWaiting() follows this chat’s waiting reviews', async () => {
  const api = stub()
  const { rerender, ref } = renderTab()
  const req = await replyWithChange(api)
  expect(ref.current!.hasWaiting()).toBe(false)
  rerender({ reviewState: waiting(req.chatId) })
  expect(ref.current!.hasWaiting()).toBe(true)
  rerender({ reviewState: waiting('33333333-3333-4333-8333-333333333333') })
  expect(ref.current!.hasWaiting()).toBe(false)
  rerender({ reviewState: waiting(req.chatId, 0) })
  expect(ref.current!.hasWaiting()).toBe(false)
})

it('hasWaiting() still knows its chat when the load failed', async () => {
  stub()
  const id = '44444444-4444-4444-8444-444444444444'
  const { ref } = renderTab({ chatId: id, reviewState: waiting(id) })
  expect(await screen.findByRole('alert')).toHaveTextContent('Chat not found')
  expect(ref.current!.chatId()).toBe(id)
  expect(ref.current!.hasWaiting()).toBe(true)
})

it('hasWaiting() knows its chat while it is still loading', () => {
  const api = stub()
  api.loadChat.mockReturnValue(new Promise(() => {}))
  const id = '44444444-4444-4444-8444-444444444444'
  const { ref } = renderTab({ chatId: id, reviewState: waiting(id) })
  expect(ref.current!.hasWaiting()).toBe(true)
})

it('a chatStatus event mid-stream keeps both the streamed text and the status', async () => {
  const api = stub()
  renderTab()
  const req = await sendMessage(api, 'update Mara')
  fire({ requestId: req.requestId, kind: 'delta', text: 'I added' })
  fire({ requestId: req.requestId, kind: 'change', change: change() })
  fireReview({
    kind: 'chatStatus',
    reviewId: REVIEW,
    chatId: req.chatId,
    relPath: 'canon/mara.md',
    status: 'accepted'
  })
  fire({ requestId: req.requestId, kind: 'delta', text: ' Ilan.' })
  fire({ requestId: req.requestId, kind: 'done', stopped: false })
  expect(screen.getByText('I added Ilan.')).toBeInTheDocument()
  expect(screen.getByText('Accepted')).toBeInTheDocument()
  await waitFor(() => expect(api.saveChat).toHaveBeenCalledTimes(2))
  const last = savedThreads(api)[1].messages.at(-1)!
  expect(last.content).toBe('I added Ilan.')
  expect(last.changes).toEqual([change({ status: 'accepted' })])
})

it('a chatStatus event updates its entries without saving', async () => {
  const api = stub()
  renderTab()
  const req = await replyWithChange(api)
  fireReview({
    kind: 'chatStatus',
    reviewId: REVIEW,
    chatId: '33333333-3333-4333-8333-333333333333',
    relPath: 'canon/mara.md',
    status: 'rejected'
  })
  expect(screen.getByText('No longer available')).toBeInTheDocument()
  fireReview({
    kind: 'chatStatus',
    reviewId: REVIEW,
    chatId: req.chatId,
    relPath: 'canon/mara.md',
    status: 'accepted'
  })
  expect(screen.getByText('Accepted')).toBeInTheDocument()
  fireReview({
    kind: 'chatStatus',
    reviewId: REVIEW,
    chatId: req.chatId,
    relPath: 'canon/mara.md',
    status: 'failed',
    error: 'should not apply: not pending'
  })
  expect(screen.queryByRole('alert')).toBeNull()
  fireReview({
    kind: 'chatStatus',
    chatId: req.chatId,
    relPath: 'canon/mara.md',
    reviewId: REVIEW,
    status: 'undone'
  })
  expect(screen.getByText('Undone')).toBeInTheDocument()
  await act(async () => {
    await Promise.resolve()
  })
  expect(api.saveChat).toHaveBeenCalledTimes(2)
})

it('two replies changing the same file in separate reviews: statuses and Undo reach only their own', async () => {
  const api = stub()
  const { rerender } = renderTab()
  const first = await replyWithChange(api)
  fireReview({
    kind: 'chatStatus',
    chatId: first.chatId,
    relPath: 'canon/mara.md',
    reviewId: REVIEW,
    status: 'accepted'
  })
  const second = await sendMessage(api, 'and her brother?', 2)
  fire({ requestId: second.requestId, kind: 'delta', text: 'Ilan is older.' })
  fire({ requestId: second.requestId, kind: 'change', change: change({ reviewId: 'review-2' }) })
  fire({ requestId: second.requestId, kind: 'delta', text: ' And the scar.' })
  fire({ requestId: second.requestId, kind: 'change', change: change({ reviewId: 'review-2' }) })
  fire({ requestId: second.requestId, kind: 'done', stopped: false })
  // A late status from the first review must not flip the second reply's waiting entry.
  fireReview({
    kind: 'chatStatus',
    chatId: first.chatId,
    relPath: 'canon/mara.md',
    reviewId: REVIEW,
    status: 'rejected'
  })
  const replyOf = (text: string): HTMLElement =>
    screen.getByText(text).closest('.cb-chat-reply') as HTMLElement
  expect(within(replyOf('Ilan is older. And the scar.')).queryByText('Rejected')).toBeNull()
  fireReview({
    kind: 'chatStatus',
    chatId: first.chatId,
    relPath: 'canon/mara.md',
    reviewId: 'review-2',
    status: 'accepted'
  })
  rerender({
    reviewState: { reviews: [], undoable: [{ relPath: 'canon/mara.md', reviewId: 'review-2' }] }
  })
  expect(within(replyOf('I added Ilan.')).queryByRole('button', { name: 'Undo' })).toBeNull()
  expect(
    within(replyOf('Ilan is older. And the scar.')).getByRole('button', { name: 'Undo' })
  ).toBeInTheDocument()
  fireReview({
    kind: 'chatStatus',
    chatId: first.chatId,
    relPath: 'canon/mara.md',
    reviewId: 'review-2',
    status: 'undone'
  })
  expect(within(replyOf('I added Ilan.')).getByText('Accepted')).toBeInTheDocument()
  expect(within(replyOf('Ilan is older. And the scar.')).getByText('Undone')).toBeInTheDocument()
})

it('a failed chatStatus shows its error', async () => {
  const api = stub()
  renderTab()
  const req = await replyWithChange(api)
  fireReview({
    kind: 'chatStatus',
    reviewId: REVIEW,
    chatId: req.chatId,
    relPath: 'canon/mara.md',
    status: 'failed',
    error: 'These changes moved on. Look again.'
  })
  expect(screen.getByRole('alert')).toHaveTextContent('These changes moved on. Look again.')
})

it('Undo saves typed text first, then undoes the accept', async () => {
  const api = stub()
  const order: string[] = []
  const { rerender } = renderTab()
  const req = await replyWithChange(api)
  fireReview({
    kind: 'chatStatus',
    reviewId: REVIEW,
    chatId: req.chatId,
    relPath: 'canon/mara.md',
    status: 'accepted'
  })
  rerender({
    reviewState: { reviews: [], undoable: [{ relPath: 'canon/mara.md', reviewId: REVIEW }] }
  })
  vi.mocked(flushAll).mockImplementation(async () => {
    order.push('flush')
  })
  api.undoAccept.mockImplementation(async () => {
    order.push('undo')
  })
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
  await waitFor(() => expect(api.undoAccept).toHaveBeenCalledWith('/p', 'canon/mara.md'))
  expect(order).toEqual(['flush', 'undo'])
})

it('a failed Undo shows the error', async () => {
  const api = stub()
  const { rerender } = renderTab()
  const req = await replyWithChange(api)
  fireReview({
    kind: 'chatStatus',
    reviewId: REVIEW,
    chatId: req.chatId,
    relPath: 'canon/mara.md',
    status: 'accepted'
  })
  rerender({
    reviewState: { reviews: [], undoable: [{ relPath: 'canon/mara.md', reviewId: REVIEW }] }
  })
  api.undoAccept.mockRejectedValue(new Error('The file changed since.'))
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('The file changed since.')
})

it('Undo clears only its own earlier error', async () => {
  const api = stub()
  const { rerender } = renderTab()
  const req = await replyWithChange(api)
  fireReview({
    kind: 'chatStatus',
    reviewId: REVIEW,
    chatId: req.chatId,
    relPath: 'canon/mara.md',
    status: 'accepted'
  })
  rerender({
    reviewState: { reviews: [], undoable: [{ relPath: 'canon/mara.md', reviewId: REVIEW }] }
  })
  const next = await sendMessage(api, 'and her brother?', 2)
  api.undoAccept.mockRejectedValueOnce(new Error('The file changed since.'))
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('The file changed since.')
  api.saveChat.mockRejectedValueOnce(new Error('Chat file is unreadable'))
  fire({ requestId: next.requestId, kind: 'delta', text: 'Ilan is older.' })
  fire({ requestId: next.requestId, kind: 'done', stopped: false })
  await waitFor(() =>
    expect(screen.getByRole('alert')).toHaveTextContent('Chat file is unreadable')
  )
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
  await waitFor(() => expect(api.undoAccept).toHaveBeenCalledTimes(2))
  await waitFor(() =>
    expect(screen.getByRole('alert')).not.toHaveTextContent('The file changed since.')
  )
  expect(screen.getByRole('alert')).toHaveTextContent('Chat file is unreadable')
})

it('the next message tells the model about the change', async () => {
  const api = stub()
  renderTab()
  const req = await replyWithChange(api)
  fireReview({
    kind: 'chatStatus',
    reviewId: REVIEW,
    chatId: req.chatId,
    relPath: 'canon/mara.md',
    status: 'accepted'
  })
  const next = await sendMessage(api, 'thanks', 2)
  expect(next.messages).toEqual([
    { role: 'user', content: 'update Mara' },
    {
      role: 'assistant',
      content: 'I added Ilan.\n\n[Suggested changes to canon/mara.md: accepted]'
    },
    { role: 'user', content: 'thanks' }
  ])
})

const ENDED_AT = '2026-10-03T00:00:00.000Z'
const sessionThread = (endedAt?: string): ChatThread => ({
  version: 1,
  id: '33333333-3333-4333-8333-333333333333',
  title: 'Brainstorm: the ship',
  createdAt: '2026-10-03T00:00:00.000Z',
  updatedAt: '2026-10-03T00:00:00.000Z',
  messages: [
    { role: 'user', content: 'the ship', at: '2026-10-03T00:00:00.000Z' },
    { role: 'assistant', content: 'Which ship?', at: '2026-10-03T00:00:01.000Z' }
  ],
  session: endedAt ? { goal: 'the ship', endedAt } : { goal: 'the ship' }
})

function stubSession(endedAt?: string): Api {
  const t = sessionThread(endedAt)
  const api = stub({ [t.id]: t })
  renderTab({ chatId: t.id })
  return api
}

const banner = (): HTMLElement => screen.getByRole('status')

/** Opens the saved session thread and presses End session. */
async function endSession(api: Api): Promise<ChatRequest> {
  await screen.findByText('Which ship?')
  fireEvent.click(within(banner()).getByRole('button', { name: 'End session' }))
  await waitFor(() => expect(api.startChat).toHaveBeenCalledTimes(1))
  return api.startChat.mock.calls[0][0] as ChatRequest
}

it('startSession opens the form, and starting sends the goal into a new thread', async () => {
  const api = stub({ [saved.id]: saved })
  const { ref } = renderTab({ chatId: saved.id, startSession: true })
  await screen.findByText('new question')
  const form = screen.getByRole('form', { name: 'Start a brainstorm session' })
  expect(screen.queryByLabelText('Message')).toBeNull()
  fireEvent.change(within(form).getByLabelText('What do you want to figure out?'), {
    target: { value: '  the ship  ' }
  })
  fireEvent.click(within(form).getByRole('button', { name: 'Start session' }))
  await waitFor(() => expect(api.startChat).toHaveBeenCalledTimes(1))
  const req = api.startChat.mock.calls[0][0] as ChatRequest
  expect(req.session).toEqual({ goal: 'the ship', phase: 'brainstorm' })
  expect(req.messages).toEqual([{ role: 'user', content: 'the ship' }])
  expect(req.chatId).not.toBe(saved.id)
  expect(screen.queryByRole('form')).toBeNull()
  await waitFor(() => expect(api.saveChat).toHaveBeenCalledTimes(1))
  const first = savedThreads(api)[0]
  expect(first.id).toBe(req.chatId)
  expect(first.title).toBe('Brainstorm: the ship')
  expect(first.session).toEqual({ goal: 'the ship' })
  expect(ref.current!.chatId()).toBe(req.chatId)
  expect(banner()).toHaveTextContent('Brainstorm: the ship')
  expect(within(screen.getByRole('log')).queryByText('new question')).toBeNull()
})

it('Cancel closes the form and keeps the thread', async () => {
  const api = stub({ [saved.id]: saved })
  renderTab({ chatId: saved.id, startSession: true })
  await screen.findByText('new question')
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(screen.queryByRole('form')).toBeNull()
  expect(screen.getByLabelText('Message')).toBeInTheDocument()
  expect(screen.getByText('new question')).toBeInTheDocument()
  expect(api.startChat).not.toHaveBeenCalled()
})

it('messages in an open session carry the brainstorm phase', async () => {
  const api = stubSession()
  await screen.findByText('Which ship?')
  const req = await sendMessage(api, 'a freighter')
  expect(req.session).toEqual({ goal: 'the ship', phase: 'brainstorm' })
})

it('ending a session sends the end message and marks it ended', async () => {
  const api = stubSession()
  const req = await endSession(api)
  expect(req.session).toEqual({ goal: 'the ship', phase: 'end' })
  expect(req.messages.at(-1)).toEqual({ role: 'user', content: END_SESSION_MESSAGE })
  expect(within(banner()).getByRole('button', { name: 'End session' })).toBeDisabled()
  fire({ requestId: req.requestId, kind: 'delta', text: 'Here is the log.' })
  fire({ requestId: req.requestId, kind: 'done', stopped: false })
  await waitFor(() =>
    expect(savedThreads(api).at(-1)?.session?.endedAt).toEqual(expect.any(String))
  )
  expect(savedThreads(api).at(-1)?.messages.at(-1)?.content).toBe('Here is the log.')
  expect(banner()).toHaveTextContent('Brainstorm: the ship · Ended')
  expect(within(banner()).queryByRole('button')).toBeNull()
})

it('a failed end keeps the session open', async () => {
  const api = stubSession()
  const req = await endSession(api)
  fire({ requestId: req.requestId, kind: 'error', message: 'Couldn’t reach OpenAI.' })
  await waitFor(() => expect(api.saveChat).toHaveBeenCalledTimes(2))
  expect(savedThreads(api).every((t) => t.session?.endedAt === undefined)).toBe(true)
  expect(banner()).not.toHaveTextContent('Ended')
  expect(within(banner()).getByRole('button', { name: 'End session' })).toBeEnabled()
})

it('a stopped end keeps the session open', async () => {
  const api = stubSession()
  const req = await endSession(api)
  fire({ requestId: req.requestId, kind: 'delta', text: 'Half a log' })
  fire({ requestId: req.requestId, kind: 'done', stopped: true })
  await waitFor(() => expect(api.saveChat).toHaveBeenCalledTimes(2))
  expect(savedThreads(api).every((t) => t.session?.endedAt === undefined)).toBe(true)
  expect(within(banner()).getByRole('button', { name: 'End session' })).toBeEnabled()
})

it('an ended session sends plain messages', async () => {
  const api = stubSession(ENDED_AT)
  await screen.findByText('Which ship?')
  expect(banner()).toHaveTextContent('Brainstorm: the ship · Ended')
  const req = await sendMessage(api, 'one more thing')
  expect('session' in req).toBe(false)
})
