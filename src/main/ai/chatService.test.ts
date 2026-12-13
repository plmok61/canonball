import { promises as fs } from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createChatService, MAX_TOOL_ROUNDS } from './chatService'
import { buildInstructions } from './instructions'
import { ProviderError } from './errors'
import { SESSION_STANCE } from './sessions'
import { createReviewStore, type ReviewStore } from './reviews'
import { createProject } from '../projectFs'
import type { FetchFn, ProviderConfig } from './adapter'
import type { ChatEvent, ChatRequest } from '../../shared/ai'

const CHAT = '11111111-1111-4111-8111-111111111111'
const newReviews = (): ReviewStore =>
  createReviewStore({
    events: { changed: () => undefined, fileWritten: () => undefined, chatStatus: () => undefined }
  })
const local: ProviderConfig = { provider: 'local', apiKey: null, baseUrl: 'http://localhost:1/v1' }
const resolveLocal = async (): Promise<ProviderConfig> => local

const req = (requestId = 'r1'): ChatRequest => ({
  requestId,
  chatId: CHAT,
  model: { provider: 'local', model: 'llama3' },
  messages: [{ role: 'user', content: 'Hi' }]
})

const enc = new TextEncoder()
const delta = (t: string): string =>
  `data: ${JSON.stringify({ choices: [{ delta: { content: t } }] })}\n\n`

function sse(lines: string[]): Response {
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      for (const l of lines) c.enqueue(enc.encode(l))
      c.close()
    }
  })
  return new Response(body, { status: 200 })
}

function collect(): { events: ChatEvent[]; ended: Promise<void>; send: (e: ChatEvent) => void } {
  const events: ChatEvent[] = []
  let end!: () => void
  const ended = new Promise<void>((r) => (end = r))
  return {
    events,
    ended,
    send: (e) => {
      events.push(e)
      if (e.kind === 'done' || e.kind === 'error') end()
    }
  }
}

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 10))

afterEach(() => {
  vi.restoreAllMocks()
})

it('streams deltas then done', async () => {
  let body: { messages: { role: string; content: string }[] } | null = null
  const fetchFn: FetchFn = async (_url, init) => {
    body = JSON.parse(init!.body as string)
    return sse([delta('Hel'), delta('lo'), 'data: [DONE]\n\n'])
  }
  const chat = createChatService({
    resolve: resolveLocal,
    fetch: fetchFn,
    reviews: newReviews()
  })
  const c = collect()
  chat.start(req(), null, c.send)
  await c.ended
  await tick()
  expect(c.events).toEqual([
    { requestId: 'r1', kind: 'delta', text: 'Hel' },
    { requestId: 'r1', kind: 'delta', text: 'lo' },
    { requestId: 'r1', kind: 'done', stopped: false }
  ])
  expect(body!.messages[0]).toEqual({
    role: 'system',
    content: buildInstructions({ mode: 'none', memory: [] })
  })
})

it('cancel ends with done stopped:true and aborts the fetch signal', async () => {
  let signal: AbortSignal | undefined
  const fetchFn: FetchFn = async (_url, init) => {
    signal = init!.signal ?? undefined
    const s = signal!
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(enc.encode(delta('Part')))
        s.addEventListener('abort', () => c.error(new DOMException('Aborted', 'AbortError')))
      }
    })
    return new Response(stream, { status: 200 })
  }
  const chat = createChatService({
    resolve: resolveLocal,
    fetch: fetchFn,
    reviews: newReviews()
  })
  const events: ChatEvent[] = []
  let gotDelta!: () => void
  const firstDelta = new Promise<void>((r) => (gotDelta = r))
  chat.start(req(), null, (e) => {
    events.push(e)
    if (e.kind === 'delta') gotDelta()
  })
  await firstDelta
  chat.cancel('r1')
  await tick()
  expect(signal!.aborted).toBe(true)
  expect(events).toEqual([
    { requestId: 'r1', kind: 'delta', text: 'Part' },
    { requestId: 'r1', kind: 'done', stopped: true }
  ])
})

it('a provider error becomes an error event', async () => {
  const fetchFn: FetchFn = async () => new Response('{"error":{"message":"x"}}', { status: 429 })
  const chat = createChatService({
    resolve: resolveLocal,
    fetch: fetchFn,
    reviews: newReviews()
  })
  const c = collect()
  chat.start(req(), null, c.send)
  await c.ended
  await tick()
  expect(c.events).toEqual([
    {
      requestId: 'r1',
      kind: 'error',
      message: 'Local server is busy or rate-limiting requests. Try again in a moment.'
    }
  ])
})

it('a missing key from resolve becomes an error event', async () => {
  const chat = createChatService({
    resolve: async () => {
      throw new ProviderError('Add your OpenAI API key in Settings.')
    },
    fetch: async () => {
      throw new Error('unexpected fetch')
    },
    reviews: newReviews()
  })
  const c = collect()
  chat.start(req(), null, c.send)
  await c.ended
  expect(c.events).toEqual([
    { requestId: 'r1', kind: 'error', message: 'Add your OpenAI API key in Settings.' }
  ])
})

it('an unexpected error is reported without details', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  let fetched = false
  // A response whose `ok` getter throws escapes the adapter's error mapping, so
  // a plain TypeError reaches the chat service after the request is in flight.
  const fetchFn: FetchFn = async () => {
    fetched = true
    return {
      get ok(): boolean {
        throw new TypeError('internal detail')
      }
    } as unknown as Response
  }
  const chat = createChatService({
    resolve: async () => ({ ...local, apiKey: 'sk-private-key' }),
    fetch: fetchFn,
    reviews: newReviews()
  })
  const c = collect()
  const secretText = 'Chapter nine: the lighthouse keeper lies'
  chat.start(
    {
      requestId: 'req-private-id',
      chatId: CHAT,
      model: { provider: 'local', model: 'private-model' },
      messages: [{ role: 'user', content: secretText }]
    },
    null,
    c.send
  )
  await c.ended
  expect(fetched).toBe(true)
  expect(c.events).toEqual([
    {
      requestId: 'req-private-id',
      kind: 'error',
      message: 'Something went wrong talking to Local server.'
    }
  ])
  expect(log).toHaveBeenCalled()
  const logged = JSON.stringify(log.mock.calls)
  for (const leak of [
    secretText,
    'lighthouse',
    'sk-private-key',
    'req-private-id',
    'private-model'
  ])
    expect(logged).not.toContain(leak)
})

it('ignores a duplicate active requestId and allows reuse once finished', async () => {
  let calls = 0
  let release!: () => void
  const gate = new Promise<void>((r) => (release = r))
  const fetchFn: FetchFn = async () => {
    calls++
    if (calls === 1) await gate
    return sse([delta('ok'), 'data: [DONE]\n\n'])
  }
  const chat = createChatService({
    resolve: resolveLocal,
    fetch: fetchFn,
    reviews: newReviews()
  })
  const a = collect()
  const b = collect()
  chat.start(req(), null, a.send)
  chat.start(req(), null, b.send)
  release()
  await a.ended
  await tick()
  expect(b.events).toEqual([])
  expect(calls).toBe(1)
  const again = collect()
  chat.start(req(), null, again.send)
  await again.ended
  expect(again.events.at(-1)).toEqual({ requestId: 'r1', kind: 'done', stopped: false })
  expect(calls).toBe(2)
})

it('cancelAll stops every active request', async () => {
  const fetchFn: FetchFn = async (_url, init) =>
    new Promise<Response>((_res, rej) => {
      init!.signal!.addEventListener('abort', () => rej(new DOMException('Aborted', 'AbortError')))
    })
  const chat = createChatService({
    resolve: resolveLocal,
    fetch: fetchFn,
    reviews: newReviews()
  })
  const a = collect()
  const b = collect()
  chat.start(req('a'), null, a.send)
  chat.start(req('b'), null, b.send)
  await tick()
  chat.cancelAll()
  await tick()
  expect(a.events).toEqual([{ requestId: 'a', kind: 'done', stopped: true }])
  expect(b.events).toEqual([{ requestId: 'b', kind: 'done', stopped: true }])
})

describe('with a project', () => {
  const TEMPLATE = path.resolve(__dirname, '../../../template')
  const IDEAS = 'A tidal city.\nA quiet king.\n'
  const CH1 = 'The rain kept on.\n'
  let tmp: string
  let root: string

  beforeEach(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'canonball-chat-'))
    root = path.join(tmp, 'project')
    await createProject(root, TEMPLATE)
    await fs.writeFile(path.join(root, 'notes/ideas.md'), IDEAS)
    await fs.writeFile(path.join(root, 'drafts/ch1.md'), CH1)
  })
  afterEach(async () => {
    await fs.rm(tmp, { recursive: true, force: true })
  })

  const disk = (rel: string): Promise<string> => fs.readFile(path.join(root, rel), 'utf8')

  const toolCall = (id: string, name: string, args: Record<string, unknown>): string[] => [
    `data: ${JSON.stringify({
      choices: [
        {
          delta: {
            tool_calls: [
              {
                index: 0,
                id,
                type: 'function',
                function: { name, arguments: JSON.stringify(args) }
              }
            ]
          }
        }
      ]
    })}\n\n`,
    `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })}\n\n`,
    'data: [DONE]\n\n'
  ]

  interface Body {
    messages: { role: string; content: string | null; tool_call_id?: string }[]
    tools?: unknown[]
  }

  /** Answers request n with script[n] (the last entry repeats); records every body. */
  function scripted(script: (() => Response)[]): { fetch: FetchFn; bodies: Body[] } {
    const bodies: Body[] = []
    return {
      bodies,
      fetch: async (_url, init) => {
        bodies.push(JSON.parse(init!.body as string))
        return script[Math.min(bodies.length - 1, script.length - 1)]()
      }
    }
  }

  const service = (fetchFn: FetchFn): ReturnType<typeof createChatService> =>
    createChatService({ resolve: resolveLocal, fetch: fetchFn, reviews: newReviews() })

  const textOf = (events: ChatEvent[]): string =>
    events.map((e) => (e.kind === 'delta' ? e.text : '')).join('')

  it('separates text from different tool rounds', async () => {
    const f = scripted([
      () => sse([delta('Let me look.'), ...toolCall('c1', 'list_files', {})]),
      () => sse([delta('Found it.'), 'data: [DONE]\n\n'])
    ])
    const chat = service(f.fetch)
    const c = collect()
    chat.start(req(), root, c.send)
    await c.ended
    expect(textOf(c.events)).toBe('Let me look.\n\nFound it.')
  })

  it('adds no separator when the new round says nothing', async () => {
    const f = scripted([
      () => sse([delta('Let me look.'), ...toolCall('c1', 'list_files', {})]),
      () => sse(['data: [DONE]\n\n'])
    ])
    const chat = service(f.fetch)
    const c = collect()
    chat.start(req(), root, c.send)
    await c.ended
    expect(textOf(c.events)).toBe('Let me look.')
  })

  it('runs read tools and answers', async () => {
    const f = scripted([
      () => sse(toolCall('c1', 'read_file', { path: 'notes/ideas.md' })),
      () => sse([delta('The city '), delta('is tidal.'), 'data: [DONE]\n\n'])
    ])
    const chat = service(f.fetch)
    const c = collect()
    chat.start(req(), root, c.send)
    await c.ended
    expect(f.bodies).toHaveLength(2)
    expect(f.bodies[0].tools).toHaveLength(4)
    const toolMsg = f.bodies[1].messages.find((m) => m.role === 'tool')
    expect(toolMsg).toEqual({ role: 'tool', tool_call_id: 'c1', content: IDEAS })
    expect(c.events).toEqual([
      { requestId: 'r1', kind: 'delta', text: 'The city ' },
      { requestId: 'r1', kind: 'delta', text: 'is tidal.' },
      { requestId: 'r1', kind: 'done', stopped: false }
    ])
  })

  it('emits a change event in place of a proposal event and writes nothing', async () => {
    const f = scripted([
      () =>
        sse(
          toolCall('c1', 'propose_edit', {
            path: 'notes/ideas.md',
            edits: [{ old_text: 'quiet king', new_text: 'loud queen' }]
          })
        ),
      () => sse([delta('Suggested.'), 'data: [DONE]\n\n'])
    ])
    const chat = service(f.fetch)
    const c = collect()
    chat.start(req(), root, c.send)
    await c.ended
    const changes = c.events.filter((e) => e.kind === 'change')
    expect(changes).toEqual([
      {
        requestId: 'r1',
        kind: 'change',
        change: {
          relPath: 'notes/ideas.md',
          kind: 'edit',
          status: 'pending',
          reviewId: expect.any(String)
        }
      }
    ])
    expect(c.events.some((e) => (e.kind as string) === 'proposal')).toBe(false)
    expect(c.events.at(-1)).toEqual({ requestId: 'r1', kind: 'done', stopped: false })
    expect(await disk('notes/ideas.md')).toBe(IDEAS)
  })

  it('reads files through the review overlay', async () => {
    const reviews = newReviews()
    const real = reviews.overlay.bind(reviews)
    const read = vi.fn()
    vi.spyOn(reviews, 'overlay').mockImplementation((r, access) => {
      const o = real(r, access)
      return {
        ...o,
        read: async (rel: string) => {
          read(rel)
          return o.read(rel)
        }
      }
    })
    const f = scripted([
      () => sse(toolCall('c1', 'read_file', { path: 'notes/ideas.md' })),
      () => sse([delta('Ok.'), 'data: [DONE]\n\n'])
    ])
    const c = collect()
    createChatService({ resolve: resolveLocal, fetch: f.fetch, reviews }).start(req(), root, c.send)
    await c.ended
    expect(reviews.overlay).toHaveBeenCalledWith(root, expect.anything())
    expect(read).toHaveBeenCalledWith('notes/ideas.md')
  })

  it('stops after the tool round limit', async () => {
    const f = scripted([() => sse(toolCall('c1', 'list_files', {}))])
    const chat = service(f.fetch)
    const c = collect()
    chat.start(req(), root, c.send)
    await c.ended
    await tick()
    expect(f.bodies).toHaveLength(MAX_TOOL_ROUNDS)
    expect(c.events.slice(-2)).toEqual([
      {
        requestId: 'r1',
        kind: 'delta',
        text: '\n\n(I stopped after 10 file steps. Ask me to continue if you need more.)'
      },
      { requestId: 'r1', kind: 'done', stopped: false }
    ])
  })

  it('falls back when the model rejects tools', async () => {
    const reply =
      'Sure <canonball-edit path="notes/ideas.md"><old>quiet king</old><new>loud queen</new></canonball-edit>'
    const f = scripted([
      () => new Response('{"error":{"message":"llama3 does not support tools"}}', { status: 400 }),
      () => sse([delta(reply.slice(0, 12)), delta(reply.slice(12)), 'data: [DONE]\n\n']),
      () => sse([delta('Again.'), 'data: [DONE]\n\n'])
    ])
    const chat = service(f.fetch)
    const c = collect()
    chat.start(req(), root, c.send)
    await c.ended
    expect(f.bodies).toHaveLength(2)
    expect(f.bodies[0].tools).toBeDefined()
    expect(f.bodies[1].tools).toBeUndefined()
    expect(f.bodies[1].messages[0].content).toContain('<file path="notes/ideas.md"')
    expect(textOf(c.events)).toBe('Sure ')
    expect(c.events.filter((e) => e.kind === 'change')).toHaveLength(1)
    expect(c.events.at(-1)).toEqual({ requestId: 'r1', kind: 'done', stopped: false })
    expect(await disk('notes/ideas.md')).toBe(IDEAS)

    const again = collect()
    chat.start(req('r2'), root, again.send)
    await again.ended
    expect(f.bodies).toHaveLength(3)
    expect(f.bodies[2].tools).toBeUndefined()
    expect(f.bodies[2].messages[0].content).toContain('<file path="notes/ideas.md"')
  })

  it('a fallback block for a draft is refused in the reply', async () => {
    const block =
      '<canonball-edit path="drafts/ch1.md"><old>rain</old><new>snow</new></canonball-edit>'
    const f = scripted([
      () => new Response('{"error":{"message":"model does not support tools"}}', { status: 400 }),
      () => sse([delta(block), 'data: [DONE]\n\n'])
    ])
    const chat = service(f.fetch)
    const c = collect()
    chat.start(req(), root, c.send)
    await c.ended
    expect(c.events.filter((e) => e.kind === 'change')).toHaveLength(0)
    expect(textOf(c.events)).toContain(
      "Couldn't suggest that change: Protected files are never edited by the AI"
    )
    expect(c.events.at(-1)).toEqual({ requestId: 'r1', kind: 'done', stopped: false })
    expect(await disk('drafts/ch1.md')).toBe(CH1)
  })

  describe('brainstorm sessions', () => {
    const sessionReq = (phase: 'brainstorm' | 'end', id = 'r1'): ChatRequest => ({
      ...req(id),
      session: { goal: 'the ship arrives', phase }
    })
    const NOW = new Date(2026, 9, 31, 12, 0, 0)
    const sessionService = (
      fetchFn: FetchFn,
      reviews = newReviews()
    ): ReturnType<typeof createChatService> =>
      createChatService({
        resolve: resolveLocal,
        fetch: fetchFn,
        reviews,
        now: () => NOW
      })
    const system = (b: Body): string => b.messages[0].content ?? ''

    it('a session request carries the stance, goal and canon', async () => {
      const f = scripted([() => sse([delta('Ok.'), 'data: [DONE]\n\n'])])
      const c = collect()
      sessionService(f.fetch).start(sessionReq('brainstorm'), root, c.send)
      await c.ended
      expect(system(f.bodies[0])).toContain(SESSION_STANCE)
      expect(system(f.bodies[0])).toContain("The writer's goal for this session: the ship arrives")
      expect(system(f.bodies[0])).toContain('<file path="canon/')
    })

    it('a plain request has no session block', async () => {
      const f = scripted([() => sse([delta('Ok.'), 'data: [DONE]\n\n'])])
      const c = collect()
      sessionService(f.fetch).start(req(), root, c.send)
      await c.ended
      expect(system(f.bodies[0])).not.toContain(SESSION_STANCE)
      expect(system(f.bodies[0])).not.toContain("The writer's goal")
    })

    it('a session is ignored without a project', async () => {
      const f = scripted([() => sse([delta('Ok.'), 'data: [DONE]\n\n'])])
      const c = collect()
      sessionService(f.fetch).start(sessionReq('brainstorm'), null, c.send)
      await c.ended
      expect(system(f.bodies[0])).toBe(buildInstructions({ mode: 'none', memory: [] }))
    })

    it('the end request names the log path and date', async () => {
      const f = scripted([() => sse([delta('Ok.'), 'data: [DONE]\n\n'])])
      const c = collect()
      sessionService(f.fetch).start(sessionReq('end'), root, c.send)
      await c.ended
      expect(system(f.bodies[0])).toContain('sessions/session-1.md')
      expect(system(f.bodies[0])).toContain('2026-10-31')
    })

    it('an end session proposes the log and the decisions as reviews', async () => {
      const reviews = newReviews()
      const f = scripted([
        () =>
          sse(
            toolCall('c1', 'create_note', {
              path: 'sessions/session-1.md',
              content: '# Session 1 — 2026-10-31\n'
            })
          ),
        () =>
          sse(
            toolCall('c2', 'propose_edit', {
              path: 'canon/characters.md',
              edits: [{ old_text: '# Characters', new_text: '# Characters\n\nMara is a pilot.' }]
            })
          ),
        () =>
          sse(
            toolCall('c3', 'propose_edit', {
              path: 'canon/characters.md',
              edits: [{ old_text: '# Characters', new_text: '# Characters\n\nOrin is a king.' }]
            })
          ),
        () => sse([delta('Suggested three.'), 'data: [DONE]\n\n'])
      ])
      const before = await disk('canon/characters.md')
      expect(before).toContain('# Characters')
      const c = collect()
      sessionService(f.fetch, reviews).start(sessionReq('end'), root, c.send)
      await c.ended
      const made = c.events.filter((e) => e.kind === 'change')
      expect(made).toHaveLength(3)
      await expect(fs.access(path.join(root, 'sessions/session-1.md'))).rejects.toThrow()
      expect(await disk('canon/characters.md')).toBe(before)
      for (const rel of ['sessions/session-1.md', 'canon/characters.md']) {
        const view = await reviews.get(root, rel)
        expect(view).not.toBeNull()
        await reviews.accept(root, rel, view!.version, 'all')
      }
      expect(await disk('sessions/session-1.md')).toContain('Session 1')
      const after = await disk('canon/characters.md')
      expect(after).toContain('Mara is a pilot.')
      expect(after).toContain('Orin is a king.')
    })

    it('fallback sessions get the end rules in tag form', async () => {
      const f = scripted([
        () =>
          new Response('{"error":{"message":"llama3 does not support tools"}}', { status: 400 }),
        () => sse([delta('Ok.'), 'data: [DONE]\n\n'])
      ])
      const chat = sessionService(f.fetch)
      const c = collect()
      chat.start(sessionReq('end'), root, c.send)
      await c.ended
      const text = system(f.bodies[1])
      expect(text).toContain(SESSION_STANCE)
      expect(text).toContain('canonball-create tag')
      expect(text).toContain('sessions/session-1.md')
      expect(text).not.toContain('Use create_note for the log')
      expect(text.indexOf('<file path=')).toBeLessThan(text.indexOf(SESSION_STANCE))

      // Already known as no-tools: the first request goes straight to the fallback form.
      const again = collect()
      chat.start(sessionReq('end', 'r2'), root, again.send)
      await again.ended
      expect(f.bodies).toHaveLength(3)
      expect(system(f.bodies[2])).toContain('canonball-create tag')
    })
  })

  it('without a project no tools are offered', async () => {
    const f = scripted([() => sse([delta('Hi.'), 'data: [DONE]\n\n'])])
    const chat = service(f.fetch)
    const c = collect()
    chat.start(req(), null, c.send)
    await c.ended
    expect(f.bodies).toHaveLength(1)
    expect(f.bodies[0].tools).toBeUndefined()
    expect(f.bodies[0].messages[0].content).toBe(buildInstructions({ mode: 'none', memory: [] }))
  })
})
