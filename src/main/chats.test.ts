import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { deleteChat, listChats, loadChat, saveChat, updateChangeStatus } from './chats'
import type { ChatThread } from '../shared/ai'
import type { ChangeStatus } from '../shared/changes'

let root: string

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'canonball-chats-'))
})
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true })
})

const ID_A = '11111111-1111-4111-8111-111111111111'
const ID_B = '22222222-2222-4222-8222-222222222222'
const ID_BAD = '33333333-3333-4333-8333-333333333333'
const R1 = 'review-1'
const R2 = 'review-2'

function thread(id: string, updatedAt: string, title = 'Hello'): ChatThread {
  return {
    version: 1,
    id,
    title,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt,
    messages: [
      { role: 'user', content: 'Hi', at: '2026-01-01T00:00:00.000Z' },
      { role: 'assistant', content: 'Hello', at: '2026-01-01T00:00:01.000Z' }
    ]
  }
}

const chatsDir = (): string => path.join(root, '.canonball', 'chats')

describe('chat storage', () => {
  it('listing a project without chats writes nothing', async () => {
    expect(await listChats(root)).toEqual([])
    expect(fs.existsSync(path.join(root, '.canonball'))).toBe(false)
  })

  it('save then load round-trips', async () => {
    const t = thread(ID_A, '2026-01-02T00:00:00.000Z')
    await saveChat(root, t)
    const raw = fs.readFileSync(path.join(chatsDir(), `${ID_A}.json`), 'utf8')
    expect(raw).toBe(JSON.stringify(t, null, 2) + '\n')
    expect(await loadChat(root, ID_A)).toEqual(t)
  })

  it('saving adds a gitignore inside the chats folder', async () => {
    await saveChat(root, thread(ID_A, '2026-01-02T00:00:00.000Z'))
    expect(fs.readFileSync(path.join(chatsDir(), '.gitignore'), 'utf8')).toBe('*\n')
    fs.writeFileSync(path.join(chatsDir(), '.gitignore'), 'custom\n')
    await saveChat(root, thread(ID_B, '2026-01-03T00:00:00.000Z'))
    expect(fs.readFileSync(path.join(chatsDir(), '.gitignore'), 'utf8')).toBe('custom\n')
  })

  it('lists newest first', async () => {
    await saveChat(root, thread(ID_A, '2026-01-02T00:00:00.000Z', 'Old'))
    await saveChat(root, thread(ID_B, '2026-01-03T00:00:00.000Z', 'New'))
    expect(await listChats(root)).toEqual([
      { id: ID_B, title: 'New', updatedAt: '2026-01-03T00:00:00.000Z' },
      { id: ID_A, title: 'Old', updatedAt: '2026-01-02T00:00:00.000Z' }
    ])
  })

  it('skips unreadable chat files', async () => {
    fs.mkdirSync(chatsDir(), { recursive: true })
    const bad = path.join(chatsDir(), `${ID_BAD}.json`)
    fs.writeFileSync(bad, '{oops')
    fs.writeFileSync(path.join(chatsDir(), 'notes.json'), '{}')
    await saveChat(root, thread(ID_A, '2026-01-02T00:00:00.000Z'))
    expect((await listChats(root)).map((c) => c.id)).toEqual([ID_A])
    await expect(loadChat(root, ID_BAD)).rejects.toThrow('Chat file is unreadable')
    expect(fs.readFileSync(bad, 'utf8')).toBe('{oops')
  })

  it('never overwrites an unreadable chat file', async () => {
    fs.mkdirSync(chatsDir(), { recursive: true })
    const bad = path.join(chatsDir(), `${ID_BAD}.json`)
    fs.writeFileSync(bad, '{oops')
    await expect(saveChat(root, thread(ID_BAD, '2026-01-02T00:00:00.000Z'))).rejects.toThrow(
      'Chat file is unreadable'
    )
    expect(fs.readFileSync(bad, 'utf8')).toBe('{oops')
  })

  it('reports a missing chat', async () => {
    await expect(loadChat(root, ID_A)).rejects.toThrow('Chat not found')
  })

  it('rejects invalid ids and shapes', async () => {
    await expect(loadChat(root, '../x')).rejects.toThrow()
    const bad = { ...thread(ID_A, 'x'), messages: [{ role: 'system', content: 'x', at: 'y' }] }
    await expect(saveChat(root, bad as unknown as ChatThread)).rejects.toThrow('Invalid chat')
    expect(fs.existsSync(path.join(root, '.canonball'))).toBe(false)
  })
})

function withChange(status: ChangeStatus, error?: string): ChatThread {
  const t = thread(ID_A, '2026-01-02T00:00:00.000Z')
  t.messages[1].changes = [
    { relPath: 'notes/a.md', kind: 'edit', status, ...(error ? { error } : {}) },
    { relPath: 'notes/b.md', kind: 'edit', status: 'pending' }
  ]
  return t
}

describe('chat status merging', () => {
  it('keeps a decided status the renderer saved over with pending', async () => {
    await saveChat(root, withChange('pending'))
    await updateChangeStatus(root, ID_A, 'notes/a.md', R1, 'accepted')
    await saveChat(root, withChange('pending'))
    const m = (await loadChat(root, ID_A)).messages[1]
    expect(m.changes![0].status).toBe('accepted')
    expect(m.changes![1].status).toBe('pending')
  })

  it('keeps the decided error too', async () => {
    await saveChat(root, withChange('pending'))
    await updateChangeStatus(root, ID_A, 'notes/a.md', R1, 'failed', 'Boom')
    await saveChat(root, withChange('pending'))
    const c = (await loadChat(root, ID_A)).messages[1].changes![0]
    expect(c.status).toBe('failed')
    expect(c.error).toBe('Boom')
  })

  it('undone replaces accepted but not rejected', async () => {
    await saveChat(root, withChange('pending'))
    await updateChangeStatus(root, ID_A, 'notes/a.md', R1, 'accepted')
    await updateChangeStatus(root, ID_A, 'notes/a.md', R1, 'undone')
    await updateChangeStatus(root, ID_A, 'notes/b.md', R1, 'rejected')
    await updateChangeStatus(root, ID_A, 'notes/b.md', R1, 'undone')
    const ch = (await loadChat(root, ID_A)).messages[1].changes!
    expect(ch[0].status).toBe('undone')
    expect(ch[1].status).toBe('rejected')
  })

  it('accepting does not overwrite an already decided entry', async () => {
    await saveChat(root, withChange('pending'))
    await updateChangeStatus(root, ID_A, 'notes/a.md', R1, 'rejected')
    await updateChangeStatus(root, ID_A, 'notes/a.md', R1, 'accepted')
    expect((await loadChat(root, ID_A)).messages[1].changes![0].status).toBe('rejected')
  })

  it('a status reaches only the entries of its own review', async () => {
    const t = thread(ID_A, '2026-01-02T00:00:00.000Z')
    t.messages.push(
      { role: 'user', content: 'Again', at: '2026-01-01T00:00:02.000Z' },
      { role: 'assistant', content: 'Done', at: '2026-01-01T00:00:03.000Z' },
      { role: 'user', content: 'Once more', at: '2026-01-01T00:00:04.000Z' },
      { role: 'assistant', content: 'Here', at: '2026-01-01T00:00:05.000Z' }
    )
    t.messages[1].changes = [
      { relPath: 'notes/a.md', kind: 'edit', status: 'accepted', reviewId: R1 }
    ]
    t.messages[3].changes = [
      { relPath: 'notes/a.md', kind: 'edit', status: 'pending', reviewId: R1 }
    ]
    t.messages[5].changes = [
      { relPath: 'notes/a.md', kind: 'edit', status: 'pending', reviewId: R2 }
    ]
    await saveChat(root, t)
    await updateChangeStatus(root, ID_A, 'notes/a.md', R2, 'accepted')
    await updateChangeStatus(root, ID_A, 'notes/a.md', R2, 'undone')
    const m = (await loadChat(root, ID_A)).messages
    expect(m[1].changes![0].status).toBe('accepted')
    expect(m[3].changes![0].status).toBe('pending')
    expect(m[5].changes![0]).toEqual({
      relPath: 'notes/a.md',
      kind: 'edit',
      status: 'undone',
      reviewId: R2
    })
  })

  it('status updates and saves run in order for one chat', async () => {
    await saveChat(root, withChange('pending'))
    const next = withChange('pending')
    next.messages.push({ role: 'user', content: 'More', at: '2026-01-01T00:00:02.000Z' })
    const p1 = updateChangeStatus(root, ID_A, 'notes/a.md', R1, 'accepted')
    const p2 = saveChat(root, next)
    await Promise.all([p1, p2])
    const t = await loadChat(root, ID_A)
    expect(t.messages).toHaveLength(3)
    expect(t.messages[1].changes![0].status).toBe('accepted')
  })

  it('leaves a missing or unreadable chat alone', async () => {
    await updateChangeStatus(root, ID_A, 'notes/a.md', R1, 'accepted')
    expect(fs.existsSync(path.join(root, '.canonball'))).toBe(false)
    fs.mkdirSync(chatsDir(), { recursive: true })
    const bad = path.join(chatsDir(), `${ID_BAD}.json`)
    fs.writeFileSync(bad, '{oops')
    await updateChangeStatus(root, ID_BAD, 'notes/a.md', R1, 'accepted')
    expect(fs.readFileSync(bad, 'utf8')).toBe('{oops')
  })

  it('deleteChat removes the file and refuses a bad id', async () => {
    await saveChat(root, thread(ID_A, '2026-01-02T00:00:00.000Z'))
    await deleteChat(root, ID_A)
    await expect(loadChat(root, ID_A)).rejects.toThrow('Chat not found')
    await deleteChat(root, ID_A)
    await expect(deleteChat(root, '../x')).rejects.toThrow('Invalid chat id')
  })
})
