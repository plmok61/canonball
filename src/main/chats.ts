import { promises as fsp } from 'fs'
import { CHAT_ID_RE, parseChatThread, type ChatSummary, type ChatThread } from '../shared/ai'
import type { ChangeStatus, FileChange } from '../shared/changes'
import { resolveInside, writeDoc } from './projectFs'

export const CHATS_REL = '.canonball/chats'

const FILE_RE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.json$/

function chatRel(id: string): string {
  if (typeof id !== 'string' || !CHAT_ID_RE.test(id)) throw new Error('Invalid chat id')
  return `${CHATS_REL}/${id}.json`
}

async function readThread(root: string, id: string): Promise<ChatThread> {
  const full = resolveInside(root, chatRel(id))
  let raw: string
  try {
    raw = await fsp.readFile(full, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT')
      throw new Error('Chat not found', { cause: err })
    throw new Error('Chat file is unreadable', { cause: err })
  }
  let json: unknown
  try {
    json = JSON.parse(raw)
  } catch {
    throw new Error('Chat file is unreadable')
  }
  const thread = parseChatThread(json)
  if (!thread || thread.id !== id) throw new Error('Chat file is unreadable')
  return thread
}

export async function listChats(root: string): Promise<ChatSummary[]> {
  let names: string[]
  try {
    names = await fsp.readdir(resolveInside(root, CHATS_REL))
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return []
    throw err
  }
  const out: ChatSummary[] = []
  for (const name of names) {
    const m = FILE_RE.exec(name)
    if (!m) continue
    try {
      const t = await readThread(root, m[1])
      out.push({ id: t.id, title: t.title, updatedAt: t.updatedAt })
    } catch {
      // Unreadable files are skipped, never overwritten.
    }
  }
  return out.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0))
}

export function loadChat(root: string, id: string): Promise<ChatThread> {
  return readThread(root, id)
}

const queues = new Map<string, Promise<unknown>>()

/** One promise chain per root + chat id, so saves, status updates and deletes never interleave. */
function enqueue<T>(root: string, id: string, job: () => Promise<T>): Promise<T> {
  const key = `${root}\0${id}`
  const run = (queues.get(key) ?? Promise.resolve()).then(job, job)
  const tail = run.catch(() => undefined)
  queues.set(key, tail)
  void tail.then(() => {
    if (queues.get(key) === tail) queues.delete(key)
  })
  return run
}

/** Main's decided statuses win over stale `pending` entries the renderer saved. */
function mergeDecided(incoming: ChatThread, onDisk: ChatThread): ChatThread {
  const messages = incoming.messages.map((m, i) => {
    const old = onDisk.messages[i]
    if (!m.changes || !old || old.at !== m.at || !old.changes) return m
    const changes = m.changes.map((c) => {
      const f = old.changes!.find((x) => x.relPath === c.relPath)
      if (!f || f.status === 'pending') return c
      const merged: FileChange = { ...c, status: f.status }
      if (f.error !== undefined) merged.error = f.error
      else delete merged.error
      return merged
    })
    return { ...m, changes }
  })
  return { ...incoming, messages }
}

async function writeThread(root: string, thread: ChatThread): Promise<void> {
  const dir = resolveInside(root, CHATS_REL)
  await fsp.mkdir(dir, { recursive: true })
  try {
    // 'wx': keep any existing .gitignore as the writer left it.
    await fsp.writeFile(resolveInside(root, `${CHATS_REL}/.gitignore`), '*\n', {
      encoding: 'utf8',
      flag: 'wx'
    })
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
  }
  await writeDoc(root, chatRel(thread.id), JSON.stringify(thread, null, 2) + '\n')
}

export function saveChat(root: string, thread: ChatThread): Promise<void> {
  const parsed = parseChatThread(thread)
  if (!parsed) return Promise.reject(new Error('Invalid chat'))
  try {
    chatRel(parsed.id)
  } catch (err) {
    return Promise.reject(err)
  }
  return enqueue(root, parsed.id, async () => {
    let toWrite = parsed
    try {
      toWrite = mergeDecided(parsed, await readThread(root, parsed.id))
    } catch (err) {
      // A missing file is a new thread; anything else must not be overwritten.
      if ((err as Error).message !== 'Chat not found') throw err
    }
    await writeThread(root, toWrite)
  })
}

export function updateChangeStatus(
  root: string,
  chatId: string,
  relPath: string,
  status: ChangeStatus,
  error?: string
): Promise<void> {
  try {
    chatRel(chatId)
  } catch (err) {
    return Promise.reject(err)
  }
  return enqueue(root, chatId, async () => {
    let thread: ChatThread
    try {
      thread = await readThread(root, chatId)
    } catch {
      return // missing or unreadable: leave it alone
    }
    const from: ChangeStatus[] = status === 'undone' ? ['accepted', 'partly-accepted'] : ['pending']
    let touched = false
    for (const m of thread.messages) {
      if (!m.changes) continue
      m.changes = m.changes.map((c) => {
        if (c.relPath !== relPath || !from.includes(c.status)) return c
        touched = true
        const next: FileChange = { ...c, status }
        if (error !== undefined) next.error = error
        else delete next.error
        return next
      })
    }
    if (touched) await writeThread(root, thread)
  })
}

export function deleteChat(root: string, id: string): Promise<void> {
  let full: string
  try {
    full = resolveInside(root, chatRel(id))
  } catch (err) {
    return Promise.reject(err)
  }
  return enqueue(root, id, async () => {
    try {
      await fsp.unlink(full)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
    }
  })
}
