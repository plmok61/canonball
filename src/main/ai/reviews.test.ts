import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CHANGED_SINCE_PROPOSAL } from '../../shared/changes'
import type { ChangeStatus } from '../../shared/changes'
import { STALE_REVIEW } from '../../shared/reviews'
import { AccessDenied } from '../aiAccess'
import type { AiAccess } from '../aiAccess'
import { ProposalError } from './edits'
import { createReviewStore, rejectFilesAfterOp } from './reviews'
import type { ReviewStore } from './reviews'

const ROOT = '/project'
const C1 = 'chat-1'
const C2 = 'chat-2'
const P = 'notes/a.md'

let disk: Map<string, string>
let protectedPaths: Set<string>
let writes: { op: 'write' | 'create'; relPath: string; content: string }[]
let statuses: { chatId: string; relPath: string; status: ChangeStatus; error?: string }[]
/** The review id each status in `statuses` carried, in the same order. */
let statusIds: string[]
let changed: number
let written: string[]
let access: AiAccess
let store: ReviewStore

function fakeAccess(): AiAccess {
  const missing = (p: string): AccessDenied => new AccessDenied(`Not available to the AI: ${p}`)
  const guard = (p: string): void => {
    if (protectedPaths.has(p))
      throw new AccessDenied(`Protected files are never edited by the AI: ${p}`)
  }
  return {
    canonicalize: (p) => p,
    list: async () =>
      [...disk.keys()]
        .sort()
        .map((relPath) => ({ relPath, protected: protectedPaths.has(relPath) })),
    async read(p) {
      const content = disk.get(p)
      if (content === undefined) throw missing(p)
      return { content, mtimeMs: 1 }
    },
    async checkWrite(p) {
      guard(p)
      if (!disk.has(p)) throw missing(p)
      return p
    },
    async checkCreate(p) {
      guard(p)
      if (disk.has(p)) throw new AccessDenied(`File already exists: ${p}`)
      return p
    },
    async write(p, content) {
      guard(p)
      if (!disk.has(p)) throw missing(p)
      writes.push({ op: 'write', relPath: p, content })
      disk.set(p, content)
      return { content, mtimeMs: 2 }
    },
    async create(p, content) {
      guard(p)
      if (disk.has(p)) throw new AccessDenied(`File already exists: ${p}`)
      writes.push({ op: 'create', relPath: p, content })
      disk.set(p, content)
      return { content, mtimeMs: 2 }
    }
  }
}

beforeEach(() => {
  disk = new Map()
  protectedPaths = new Set()
  writes = []
  statuses = []
  statusIds = []
  changed = 0
  written = []
  access = fakeAccess()
  store = createReviewStore({
    access: () => access,
    events: {
      changed: () => changed++,
      fileWritten: (root, relPath) => {
        expect(root).toBe(ROOT)
        written.push(relPath)
      },
      chatStatus: (root, chatId, relPath, reviewId, status, error) => {
        expect(root).toBe(ROOT)
        statusIds.push(reviewId)
        statuses.push(
          error === undefined ? { chatId, relPath, status } : { chatId, relPath, status, error }
        )
      }
    }
  })
})

const view = async (): Promise<NonNullable<Awaited<ReturnType<ReviewStore['get']>>>> => {
  const v = await store.get(ROOT, P)
  expect(v).not.toBeNull()
  return v!
}

/** C1 changes a and c: two spots, both owned by C1. */
async function twoSpots(): Promise<void> {
  disk.set(P, 'a\n\nb\n\nc\n')
  await store.proposeEdit(ROOT, access, C1, P, [
    { old_text: 'a', new_text: 'A' },
    { old_text: 'c', new_text: 'C' }
  ])
}

describe('proposing', () => {
  it('builds a second edit on the waiting text and merges both chats into one review', async () => {
    disk.set(P, 'a\n\nb\n\nc\n')
    await store.proposeEdit(ROOT, access, C1, P, [{ old_text: 'a', new_text: 'A' }])
    await store.proposeEdit(ROOT, access, C2, P, [
      { old_text: 'A', new_text: 'AA' },
      { old_text: 'c', new_text: 'C' }
    ])
    const v = await view()
    expect(v.spots.map((s) => s.owners)).toEqual([[C1, C2], [C2]])
    expect(v.spots.map((s) => s.added)).toEqual([['AA\n\n'], ['C\n']])
    expect(v.base).toBe('a\n\nb\n\nc\n')
    expect(disk.get(P)).toBe('a\n\nb\n\nc\n')
    expect(writes).toEqual([])
    expect(store.state(ROOT).reviews).toEqual([
      {
        relPath: P,
        kind: 'edit',
        version: v.version,
        waiting: 2,
        waitingByChat: { [C1]: 1, [C2]: 2 }
      }
    ])
  })

  it('returns a pending change and bumps the version on every change', async () => {
    disk.set(P, 'a\n\nb\n')
    const c = await store.proposeEdit(ROOT, access, C1, P, [{ old_text: 'a', new_text: 'A' }])
    expect(c).toEqual({
      relPath: P,
      kind: 'edit',
      status: 'pending',
      reviewId: expect.any(String)
    })
    const v1 = (await view()).version
    await store.proposeEdit(ROOT, access, C1, P, [{ old_text: 'b', new_text: 'B' }])
    expect((await view()).version).toBeGreaterThan(v1)
    expect(changed).toBeGreaterThanOrEqual(2)
  })

  it('overlay read returns the proposed text', async () => {
    disk.set(P, 'a\n\nb\n\nc\n')
    disk.set('notes/other.md', 'other\n')
    await store.proposeEdit(ROOT, access, C1, P, [{ old_text: 'a', new_text: 'A' }])
    const overlay = store.overlay(ROOT, access)
    expect((await overlay.read(P)).content).toBe('A\n\nb\n\nc\n')
    expect((await overlay.read('notes/other.md')).content).toBe('other\n')
    expect(await overlay.checkWrite(P)).toBe(P)
  })

  it('refuses an edit that changes nothing', async () => {
    disk.set(P, 'a\n')
    const err = await store
      .proposeEdit(ROOT, access, C1, P, [{ old_text: 'a', new_text: 'a' }])
      .catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ProposalError)
    expect((err as Error).message).toBe("That edit doesn't change notes/a.md")
    expect(await store.get(ROOT, P)).toBeNull()
  })

  it('never writes a protected file', async () => {
    disk.set('drafts/ch1.md', 'Once.\n')
    protectedPaths.add('drafts/ch1.md')
    const err = await store
      .proposeEdit(ROOT, access, C1, 'drafts/ch1.md', [{ old_text: 'Once', new_text: 'Twice' }])
      .catch((e: unknown) => e)
    expect(err).toBeInstanceOf(AccessDenied)
    protectedPaths.add('drafts/ch2.md')
    await expect(store.proposeCreate(ROOT, access, C1, 'drafts/ch2.md', 'x')).rejects.toThrow(
      AccessDenied
    )
    expect(await store.get(ROOT, 'drafts/ch1.md')).toBeNull()
    expect(await store.get(ROOT, 'drafts/ch2.md')).toBeNull()
    expect(writes).toEqual([])
    expect(disk.get('drafts/ch1.md')).toBe('Once.\n')
  })
})

describe('accept and reject', () => {
  it('accepting one spot writes only that spot and keeps the rest waiting', async () => {
    await twoSpots()
    const v = await view()
    await store.accept(ROOT, P, v.version, 's0')
    expect(disk.get(P)).toBe('A\n\nb\n\nc\n')
    expect(writes).toEqual([{ op: 'write', relPath: P, content: 'A\n\nb\n\nc\n' }])
    expect(written).toEqual([P])
    expect(store.state(ROOT).reviews[0].waiting).toBe(1)
    const after = await view()
    expect(after.base).toBe('A\n\nb\n\nc\n')
    expect(after.spots).toHaveLength(1)
    expect(after.spots[0]).toMatchObject({ removed: ['c\n'], added: ['C\n'], owners: [C1] })
    expect(statuses).toEqual([])
    expect(store.state(ROOT).undoable).toEqual([{ relPath: P, reviewId: expect.any(String) }])
  })

  it('accept all writes the proposed text and ends the review', async () => {
    await twoSpots()
    await store.accept(ROOT, P, (await view()).version, 'all')
    expect(disk.get(P)).toBe('A\n\nb\n\nC\n')
    expect(writes).toHaveLength(1)
    expect(await store.get(ROOT, P)).toBeNull()
    expect(statuses).toEqual([{ chatId: C1, relPath: P, status: 'accepted' }])
  })

  it('rejecting writes nothing', async () => {
    await twoSpots()
    await store.reject(ROOT, P, (await view()).version, 's0')
    expect(writes).toHaveLength(0)
    expect(disk.get(P)).toBe('a\n\nb\n\nc\n')
    expect((await store.overlay(ROOT, access).read(P)).content).toBe('a\n\nb\n\nC\n')
    const v = await view()
    expect(v.spots).toHaveLength(1)
    expect(v.spots[0]).toMatchObject({ removed: ['c\n'], added: ['C\n'], owners: [C1] })
    await store.reject(ROOT, P, v.version, 'all')
    expect(writes).toHaveLength(0)
    expect(await store.get(ROOT, P)).toBeNull()
    expect(statuses).toEqual([{ chatId: C1, relPath: P, status: 'rejected' }])
  })

  it('rejects a stale version', async () => {
    await twoSpots()
    const v = await view()
    await expect(store.accept(ROOT, P, 0, 's0')).rejects.toThrow(STALE_REVIEW)
    await expect(store.reject(ROOT, P, v.version + 1, 's0')).rejects.toThrow(STALE_REVIEW)
    await expect(store.accept(ROOT, P, v.version, 's9')).rejects.toThrow(STALE_REVIEW)
    await expect(store.accept(ROOT, 'notes/none.md', 1, 'all')).rejects.toThrow(STALE_REVIEW)
    expect(writes).toEqual([])
    expect(await view()).toEqual(v)
  })

  it('sends partly-accepted once a chat’s last spot is decided', async () => {
    await twoSpots()
    await store.accept(ROOT, P, (await view()).version, 's0')
    expect(statuses).toEqual([])
    await store.reject(ROOT, P, (await view()).version, 's0')
    expect(statuses).toEqual([{ chatId: C1, relPath: P, status: 'partly-accepted' }])
    expect(await store.get(ROOT, P)).toBeNull()
    expect(disk.get(P)).toBe('A\n\nb\n\nc\n')
  })

  it('keeps owners when an accept moves the base', async () => {
    disk.set(P, 'a\n\nb\n\nc\n\nd\n')
    await store.proposeEdit(ROOT, access, C1, P, [{ old_text: 'a', new_text: 'A1\n\nA2' }])
    await store.proposeEdit(ROOT, access, C2, P, [{ old_text: 'c', new_text: 'C' }])
    await store.accept(ROOT, P, (await view()).version, 's0')
    expect(statuses).toEqual([{ chatId: C1, relPath: P, status: 'accepted' }])
    const v = await view()
    expect(v.spots).toHaveLength(1)
    expect(v.spots[0]).toMatchObject({ baseStart: 3, owners: [C2] })
    expect(store.state(ROOT).reviews[0].waitingByChat).toEqual({ [C2]: 1 })
  })

  it('rejectChat rejects shared spots for both chats and leaves the other chat’s own spots', async () => {
    disk.set(P, 'a\n\nb\n\nc\n')
    await store.proposeEdit(ROOT, access, C1, P, [{ old_text: 'a', new_text: 'A' }])
    await store.proposeEdit(ROOT, access, C2, P, [
      { old_text: 'A', new_text: 'AA' },
      { old_text: 'c', new_text: 'C' }
    ])
    await store.rejectChat(ROOT, C1)
    expect(writes).toEqual([])
    const v = await view()
    expect(v.spots).toHaveLength(1)
    expect(v.spots[0]).toMatchObject({ removed: ['c\n'], added: ['C\n'], owners: [C2] })
    expect((await store.overlay(ROOT, access).read(P)).content).toBe('a\n\nb\n\nC\n')
    expect(statuses).toEqual([{ chatId: C1, relPath: P, status: 'rejected' }])
    await store.accept(ROOT, P, v.version, 's0')
    expect(statuses).toEqual([
      { chatId: C1, relPath: P, status: 'rejected' },
      { chatId: C2, relPath: P, status: 'partly-accepted' }
    ])
  })

  it('rejectFiles rejects reviews at or under the paths and forgets their undo', async () => {
    disk.set(P, 'a\n')
    disk.set('notes/sub/b.md', 'b\n')
    disk.set('canon/c.md', 'c\n')
    await store.proposeEdit(ROOT, access, C1, P, [{ old_text: 'a', new_text: 'A' }])
    await store.accept(ROOT, P, (await view()).version, 'all')
    await store.proposeEdit(ROOT, access, C1, P, [{ old_text: 'A', new_text: 'AA' }])
    await store.proposeEdit(ROOT, access, C1, 'notes/sub/b.md', [{ old_text: 'b', new_text: 'B' }])
    await store.proposeEdit(ROOT, access, C2, 'canon/c.md', [{ old_text: 'c', new_text: 'C' }])
    statuses = []
    await store.rejectFiles(ROOT, ['notes'])
    expect(store.state(ROOT)).toEqual({
      reviews: [expect.objectContaining({ relPath: 'canon/c.md' })],
      undoable: []
    })
    expect(statuses).toEqual([
      { chatId: C1, relPath: P, status: 'rejected' },
      { chatId: C1, relPath: 'notes/sub/b.md', status: 'rejected' }
    ])
    expect(disk.get(P)).toBe('A\n')
  })
})

describe('the file changed on disk', () => {
  it('rebases onto text the writer typed meanwhile', async () => {
    disk.set(P, 'a\n\nb\n')
    await store.proposeEdit(ROOT, access, C1, P, [{ old_text: 'a', new_text: 'A' }])
    const before = await view()
    disk.set(P, 'intro\n\na\n\nb\n')
    const v = await view()
    expect(v.base).toBe('intro\n\na\n\nb\n')
    expect(v.version).toBeGreaterThan(before.version)
    expect(v.spots).toEqual([
      { id: 's0', baseStart: 1, baseEnd: 2, removed: ['a\n\n'], added: ['A\n\n'], owners: [C1] }
    ])
    expect(writes).toEqual([])
    await store.accept(ROOT, P, v.version, 's0')
    expect(disk.get(P)).toBe('intro\n\nA\n\nb\n')
  })

  it('rebases at accept time and keeps the writer’s words', async () => {
    await twoSpots()
    const v = await view()
    disk.set(P, 'a\n\nb\n\nc\n\nmine\n')
    // The spots moved under the writer: they must look again first.
    await expect(store.accept(ROOT, P, v.version, 'all')).rejects.toThrow(STALE_REVIEW)
    expect(writes).toEqual([])
    const again = await view()
    await store.accept(ROOT, P, again.version, 'all')
    expect(disk.get(P)).toBe('A\n\nb\n\nC\n\nmine\n')
  })

  it('accepts when only text away from the spots changed', async () => {
    disk.set(P, 'a\n\nb\n\nc\n\nd\n\ne\n')
    await store.proposeEdit(ROOT, access, C1, P, [{ old_text: 'b', new_text: 'B' }])
    const v = await view()
    disk.set(P, 'a\n\nb\n\nc\n\nd\n\ne and more\n')
    await store.accept(ROOT, P, v.version, 's0')
    expect(disk.get(P)).toBe('a\n\nB\n\nc\n\nd\n\ne and more\n')
  })

  it('keeps owners through a rebase', async () => {
    disk.set(P, 'a\n\nb\n\nc\n\nd\n')
    await store.proposeEdit(ROOT, access, C1, P, [{ old_text: 'a', new_text: 'A' }])
    await store.proposeEdit(ROOT, access, C2, P, [{ old_text: 'c', new_text: 'C' }])
    disk.set(P, 'x\n\ny\n\na\n\nb\n\nc\n\nd\n')
    const v = await view()
    expect(v.spots.map((s) => [s.baseStart, s.owners])).toEqual([
      [2, [C1]],
      [4, [C2]]
    ])
  })

  it('ends the review as failed when the writer changed the spot itself', async () => {
    disk.set(P, 'a\n\nb\n')
    await store.proposeEdit(ROOT, access, C1, P, [{ old_text: 'a', new_text: 'A' }])
    await store.proposeEdit(ROOT, access, C2, P, [{ old_text: 'b', new_text: 'B' }])
    const v = await view()
    disk.set(P, 'my a\n\nb\n')
    await expect(store.accept(ROOT, P, v.version, 's0')).rejects.toThrow(CHANGED_SINCE_PROPOSAL)
    expect(statuses).toEqual([
      { chatId: C1, relPath: P, status: 'failed', error: CHANGED_SINCE_PROPOSAL },
      { chatId: C2, relPath: P, status: 'failed', error: CHANGED_SINCE_PROPOSAL }
    ])
    expect(await store.get(ROOT, P)).toBeNull()
    expect(writes).toEqual([])
    expect(disk.get(P)).toBe('my a\n\nb\n')
  })

  it('get ends a review as failed and returns null', async () => {
    disk.set(P, 'a\n\nb\n')
    await store.proposeEdit(ROOT, access, C1, P, [{ old_text: 'a', new_text: 'A' }])
    disk.set(P, 'mine\n')
    expect(await store.get(ROOT, P)).toBeNull()
    expect(statuses).toEqual([
      { chatId: C1, relPath: P, status: 'failed', error: CHANGED_SINCE_PROPOSAL }
    ])
    expect(store.state(ROOT).reviews).toEqual([])
    expect(writes).toEqual([])
  })

  it('a write failure ends the review and writes nothing', async () => {
    await twoSpots()
    protectedPaths.add(P)
    await expect(store.accept(ROOT, P, (await view()).version, 's0')).rejects.toThrow(AccessDenied)
    expect(disk.get(P)).toBe('a\n\nb\n\nc\n')
    expect(statuses).toEqual([
      {
        chatId: C1,
        relPath: P,
        status: 'failed',
        error: `Protected files are never edited by the AI: ${P}`
      }
    ])
    expect(store.state(ROOT)).toEqual({ reviews: [], undoable: [] })
  })

  it('get does not fire changed when nothing changed', async () => {
    await twoSpots()
    const n = changed
    await store.get(ROOT, P)
    await store.get(ROOT, P)
    expect(changed).toBe(n)
  })
})

describe('undo', () => {
  it('undo restores the text from before the last accept', async () => {
    await twoSpots()
    await store.accept(ROOT, P, (await view()).version, 'all')
    expect(statuses).toEqual([{ chatId: C1, relPath: P, status: 'accepted' }])
    await store.undo(ROOT, P)
    expect(disk.get(P)).toBe('a\n\nb\n\nc\n')
    expect(writes.at(-1)).toEqual({ op: 'write', relPath: P, content: 'a\n\nb\n\nc\n' })
    expect(written).toEqual([P, P])
    expect(statuses).toEqual([
      { chatId: C1, relPath: P, status: 'accepted' },
      { chatId: C1, relPath: P, status: 'undone' }
    ])
    expect(store.state(ROOT).undoable).toEqual([])
    await expect(store.undo(ROOT, P)).rejects.toThrow("Undo isn't available")
  })

  it('undo is refused after the file changed', async () => {
    await twoSpots()
    await store.accept(ROOT, P, (await view()).version, 'all')
    disk.set(P, 'typed')
    const n = writes.length
    await expect(store.undo(ROOT, P)).rejects.toThrow(
      "Undo isn't available: the file has changed since."
    )
    expect(disk.get(P)).toBe('typed')
    expect(writes).toHaveLength(n)
    expect(store.state(ROOT).undoable).toEqual([])
  })

  it('undo keeps waiting spots waiting on the restored text and sends nothing to their chats', async () => {
    disk.set(P, 'a\n\nb\n\nc\n')
    await store.proposeEdit(ROOT, access, C1, P, [
      { old_text: 'a', new_text: 'A' },
      { old_text: 'c', new_text: 'C' }
    ])
    await store.accept(ROOT, P, (await view()).version, 's0')
    await store.undo(ROOT, P)
    expect(disk.get(P)).toBe('a\n\nb\n\nc\n')
    expect(statuses).toEqual([])
    const v = await view()
    expect(v.base).toBe('a\n\nb\n\nc\n')
    expect(v.spots).toHaveLength(1)
    expect(v.spots[0]).toMatchObject({ removed: ['c\n'], added: ['C\n'], owners: [C1] })
    // Its accepted count went back down, so rejecting the rest is a plain reject.
    await store.reject(ROOT, P, v.version, 'all')
    expect(statuses).toEqual([{ chatId: C1, relPath: P, status: 'rejected' }])
  })

  it('a later accept replaces the earlier undo', async () => {
    await twoSpots()
    await store.accept(ROOT, P, (await view()).version, 's0')
    await store.accept(ROOT, P, (await view()).version, 's0')
    await store.undo(ROOT, P)
    expect(disk.get(P)).toBe('A\n\nb\n\nc\n')
  })

  it('clear drops reviews and undo', async () => {
    await twoSpots()
    await store.accept(ROOT, P, (await view()).version, 's0')
    store.clear()
    expect(store.state(ROOT)).toEqual({ reviews: [], undoable: [] })
    expect(await store.get(ROOT, P)).toBeNull()
  })
})

describe('review ids', () => {
  it('a review keeps one id; a later review at the same path gets a new one', async () => {
    disk.set(P, 'a\n\nb\n')
    const first = await store.proposeEdit(ROOT, access, C1, P, [{ old_text: 'a', new_text: 'A' }])
    const same = await store.proposeEdit(ROOT, access, C2, P, [{ old_text: 'b', new_text: 'B' }])
    expect(first.reviewId).toBeTruthy()
    expect(same.reviewId).toBe(first.reviewId)
    await store.accept(ROOT, P, (await view()).version, 'all')
    expect(statusIds).toEqual([first.reviewId, first.reviewId])
    const later = await store.proposeEdit(ROOT, access, C1, P, [{ old_text: 'A', new_text: 'AA' }])
    expect(later.reviewId).toBeTruthy()
    expect(later.reviewId).not.toBe(first.reviewId)
  })

  it('a failed status carries the id of the review that ended', async () => {
    disk.set(P, 'a\n')
    const c = await store.proposeEdit(ROOT, access, C1, P, [{ old_text: 'a', new_text: 'A' }])
    disk.set(P, 'mine\n')
    expect(await store.get(ROOT, P)).toBeNull()
    expect(statusIds).toEqual([c.reviewId])
  })

  it('undo names the review its accept came from', async () => {
    disk.set(P, 'a\n')
    const one = await store.proposeEdit(ROOT, access, C1, P, [{ old_text: 'a', new_text: 'A' }])
    await store.accept(ROOT, P, (await view()).version, 'all')
    const two = await store.proposeEdit(ROOT, access, C1, P, [{ old_text: 'A', new_text: 'AA' }])
    await store.accept(ROOT, P, (await view()).version, 'all')
    expect(store.state(ROOT).undoable).toEqual([{ relPath: P, reviewId: two.reviewId }])
    statuses = []
    statusIds = []
    await store.undo(ROOT, P)
    expect(statuses).toEqual([{ chatId: C1, relPath: P, status: 'undone' }])
    expect(statusIds).toEqual([two.reviewId])
    expect(two.reviewId).not.toBe(one.reviewId)
  })
})

describe('new files', () => {
  it('a new file is created only on accept', async () => {
    const c = await store.proposeCreate(ROOT, access, C1, 'notes/new.md', 'Hello.\n\nWorld.\n')
    expect(c).toEqual({
      relPath: 'notes/new.md',
      kind: 'create',
      status: 'pending',
      reviewId: expect.any(String)
    })
    expect(disk.has('notes/new.md')).toBe(false)
    const v = (await store.get(ROOT, 'notes/new.md'))!
    expect(v).toMatchObject({ kind: 'create', base: '' })
    expect(v.spots).toHaveLength(1)
    expect(v.spots[0].owners).toEqual([C1])
    expect((await store.overlay(ROOT, access).read('notes/new.md')).content).toBe(
      'Hello.\n\nWorld.\n'
    )
    const create = vi.spyOn(access, 'create')
    await store.accept(ROOT, 'notes/new.md', v.version, 'all')
    expect(create).toHaveBeenCalledWith('notes/new.md', 'Hello.\n\nWorld.\n')
    expect(disk.get('notes/new.md')).toBe('Hello.\n\nWorld.\n')
    expect(statuses).toEqual([{ chatId: C1, relPath: 'notes/new.md', status: 'accepted' }])
    expect(written).toEqual(['notes/new.md'])
  })

  it('refuses a second new file at a waiting path, and later edits apply to it', async () => {
    await store.proposeCreate(ROOT, access, C1, 'notes/new.md', 'Hello.\n')
    await expect(store.proposeCreate(ROOT, access, C2, 'notes/new.md', 'x')).rejects.toThrow(
      'A new file at notes/new.md is already waiting for review'
    )
    await store.proposeEdit(ROOT, access, C2, 'notes/new.md', [
      { old_text: 'Hello', new_text: 'Hi' }
    ])
    const v = (await store.get(ROOT, 'notes/new.md'))!
    expect(v.kind).toBe('create')
    expect(v.spots).toHaveLength(1)
    expect(v.spots[0].owners).toEqual([C1, C2])
    expect((await store.overlay(ROOT, access).read('notes/new.md')).content).toBe('Hi.\n')
  })

  it('ends as failed when a file with that name appeared', async () => {
    await store.proposeCreate(ROOT, access, C1, 'notes/new.md', 'Hello.\n')
    disk.set('notes/new.md', 'mine')
    expect(await store.get(ROOT, 'notes/new.md')).toBeNull()
    expect(statuses).toEqual([
      {
        chatId: C1,
        relPath: 'notes/new.md',
        status: 'failed',
        error: 'A file with this name already exists.'
      }
    ])
    expect(disk.get('notes/new.md')).toBe('mine')
    expect(writes).toEqual([])
  })

  it('rejecting a new file writes nothing', async () => {
    await store.proposeCreate(ROOT, access, C1, 'notes/new.md', 'Hello.\n')
    const v = (await store.get(ROOT, 'notes/new.md'))!
    await store.reject(ROOT, 'notes/new.md', v.version, 's0')
    expect(disk.has('notes/new.md')).toBe(false)
    expect(writes).toEqual([])
    expect(statuses).toEqual([{ chatId: C1, relPath: 'notes/new.md', status: 'rejected' }])
  })
})

describe('the queue', () => {
  it('fails a second accept on the version the first moved on from, and keeps going', async () => {
    await twoSpots()
    const v = await view()
    const first = store.accept(ROOT, P, v.version, 's0')
    const second = store.accept(ROOT, P, v.version, 's1')
    await first
    // The second accept saw the version the first one moved on from.
    await expect(second).rejects.toThrow(STALE_REVIEW)
    expect(disk.get(P)).toBe('A\n\nb\n\nc\n')
    const after = await view()
    await store.accept(ROOT, P, after.version, 's0')
    expect(disk.get(P)).toBe('A\n\nb\n\nC\n')
  })

  it('clear also drops a review an op in flight was still making', async () => {
    disk.set(P, 'a\n')
    const pending = store.proposeEdit(ROOT, access, C1, P, [{ old_text: 'a', new_text: 'A' }])
    store.clear()
    await pending
    await store.get(ROOT, 'notes/none.md')
    expect(store.state(ROOT)).toEqual({ reviews: [], undoable: [] })
  })
})

describe('a chat none of whose spots landed', () => {
  it('is rejected when another chat reverts its only spot', async () => {
    disk.set(P, 'a\n\nb\n\nc\n')
    await store.proposeEdit(ROOT, access, C1, P, [{ old_text: 'a', new_text: 'A' }])
    const c = await store.proposeEdit(ROOT, access, C2, P, [
      { old_text: 'A', new_text: 'a' },
      { old_text: 'c', new_text: 'C' }
    ])
    expect(c.status).toBe('pending')
    expect(statuses).toEqual([{ chatId: C1, relPath: P, status: 'rejected' }])
    expect((await view()).spots.map((s) => s.owners)).toEqual([[C2]])
  })

  it('returns the status settle sent when the calling chat is left with no spot', async () => {
    disk.set(P, 'a\n\nb\n')
    await store.proposeEdit(ROOT, access, C1, P, [{ old_text: 'a', new_text: 'A' }])
    const c = await store.proposeEdit(ROOT, access, C2, P, [{ old_text: 'A', new_text: 'a' }])
    expect(c).toMatchObject({ relPath: P, kind: 'edit', status: 'rejected' })
    expect(statuses).toEqual([
      { chatId: C1, relPath: P, status: 'rejected' },
      { chatId: C2, relPath: P, status: 'rejected' }
    ])
    expect(await store.get(ROOT, P)).toBeNull()
    expect(writes).toEqual([])
  })

  it('is rejected when an undo lowered its accepts to 0 and its last spot then vanished', async () => {
    await twoSpots()
    await store.accept(ROOT, P, (await view()).version, 's0')
    await store.undo(ROOT, P)
    await store.proposeEdit(ROOT, access, C2, P, [{ old_text: 'C', new_text: 'c' }])
    expect(statuses).toEqual([
      { chatId: C1, relPath: P, status: 'rejected' },
      { chatId: C2, relPath: P, status: 'rejected' }
    ])
  })
})

describe('undo and a newer review', () => {
  it('sends undone to a chat whose earlier review ended, even if it has a newer review waiting', async () => {
    disk.set(P, 'a\n\nb\n\nc\n')
    await store.proposeEdit(ROOT, access, C1, P, [{ old_text: 'a', new_text: 'A' }])
    await store.accept(ROOT, P, (await view()).version, 'all')
    await store.proposeEdit(ROOT, access, C1, P, [{ old_text: 'c', new_text: 'C' }])
    await store.undo(ROOT, P)
    expect(disk.get(P)).toBe('a\n\nb\n\nc\n')
    expect(statuses).toEqual([
      { chatId: C1, relPath: P, status: 'accepted' },
      { chatId: C1, relPath: P, status: 'undone' }
    ])
    // The newer review moved onto the restored text, its tally untouched.
    const v = await view()
    expect(v.base).toBe('a\n\nb\n\nc\n')
    expect(v.spots[0]).toMatchObject({ removed: ['c\n'], added: ['C\n'], owners: [C1] })
    await store.accept(ROOT, P, v.version, 'all')
    expect(statuses.at(-1)).toEqual({ chatId: C1, relPath: P, status: 'accepted' })
  })
})

describe('the backstop after a file op', () => {
  it('logs a failed reject without its message and never throws', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const failing = {
      ...store,
      rejectFiles: vi.fn().mockRejectedValue(new Error('secret file text'))
    }
    await expect(rejectFilesAfterOp(failing, ROOT, [P])).resolves.toBeUndefined()
    expect(failing.rejectFiles).toHaveBeenCalledWith(ROOT, [P])
    expect(err).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(err.mock.calls)).not.toContain('secret file text')
    err.mockRestore()
  })

  it('rejects the reviews when it can', async () => {
    disk.set(P, 'a\n')
    await store.proposeEdit(ROOT, access, C1, P, [{ old_text: 'a', new_text: 'A' }])
    await rejectFilesAfterOp(store, ROOT, [P])
    expect(store.state(ROOT).reviews).toEqual([])
  })
})
