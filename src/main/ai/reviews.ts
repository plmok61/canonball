/**
 * At most one review per file: the file's text on disk (base), the AI's
 * proposed text, and the block spots between them. Proposing writes nothing.
 * Text reaches the disk only through aiAccess, on Accept (or Undo, which puts
 * back the writer's own earlier text). The file is re-read before every
 * Accept and in get(); when it moved on, the spots are rebased onto it or the
 * review ends as failed. Every mutation runs on one queue.
 */
import { randomUUID } from 'crypto'
import {
  applySpots,
  carryOwners,
  findSpots,
  joinBlocks,
  rebaseSpots,
  splitBlocks
} from '../../shared/blocks'
import type { RawSpot, Spot } from '../../shared/blocks'
import { CHANGED_SINCE_PROPOSAL } from '../../shared/changes'
import type { ChangeStatus, FileChange } from '../../shared/changes'
import { STALE_REVIEW } from '../../shared/reviews'
import type { ReviewState, ReviewSummary, ReviewView } from '../../shared/reviews'
import { createAiAccess } from '../aiAccess'
import type { AiAccess } from '../aiAccess'
import { applyEdits, ProposalError } from './edits'
import type { EditSpec } from './edits'

export const UNDO_UNAVAILABLE = "Undo isn't available: the file has changed since."
export const FILE_EXISTS = 'A file with this name already exists.'

export interface ReviewStoreEvents {
  changed(): void
  fileWritten(root: string, relPath: string): void
  chatStatus(
    root: string,
    chatId: string,
    relPath: string,
    /** The review this status is about; a chat's entries from other reviews keep theirs. */
    reviewId: string,
    status: ChangeStatus,
    error?: string
  ): void
}

export interface ReviewStore {
  /** Same as `access`, except read() of a file under review returns the proposed text. */
  overlay(root: string, access: AiAccess): AiAccess
  proposeEdit(
    root: string,
    access: AiAccess,
    chatId: string,
    relPath: string,
    edits: EditSpec[]
  ): Promise<FileChange>
  proposeCreate(
    root: string,
    access: AiAccess,
    chatId: string,
    relPath: string,
    content: string
  ): Promise<FileChange>
  /** Syncs with disk first (rebase, or end the review as failed). */
  get(root: string, relPath: string): Promise<ReviewView | null>
  accept(root: string, relPath: string, version: number, spot: string | 'all'): Promise<void>
  reject(root: string, relPath: string, version: number, spot: string | 'all'): Promise<void>
  rejectChat(root: string, chatId: string): Promise<void>
  /** Rejects every review at or under these paths and forgets their Undo. */
  rejectFiles(root: string, relPaths: string[]): Promise<void>
  undo(root: string, relPath: string): Promise<void>
  state(root: string): ReviewState
  clear(): void
}

interface Review {
  /** Tells this review from earlier or later ones at the same path. */
  id: string
  root: string
  relPath: string
  kind: 'edit' | 'create'
  base: string
  proposed: string
  version: number
  spots: Spot[]
  /** Every chat with spots waiting here; a chat leaves once its final status is sent. */
  tally: Map<string, { accepted: number; rejected: number }>
  /** Set when the review ended as failed. */
  failed?: string
}

interface LastAccept {
  root: string
  relPath: string
  before: string
  after: string
  /** Chat id → number of its spots that Accept wrote. */
  owners: Map<string, number>
  /** The review the Accept came from; a later review at the same path is not it. */
  review: Review
}

const keyOf = (root: string, relPath: string): string => `${root}\0${relPath}`

function sameSpots(a: RawSpot[], b: RawSpot[]): boolean {
  const same = (x: string[], y: string[]): boolean =>
    x.length === y.length && x.every((v, i) => v === y[i])
  return (
    a.length === b.length &&
    a.every((s, i) => same(s.removed, b[i].removed) && same(s.added, b[i].added))
  )
}

/** Old spots placed against newBase (each rebased alone), so carryOwners can compare positions. */
function translate(oldBase: string[], spots: Spot[], newBase: string[]): Spot[] {
  const out: Spot[] = []
  for (const s of spots) {
    const one = rebaseSpots(oldBase, [s], newBase)
    const raws = one ? findSpots(newBase, one) : []
    if (raws.length === 0) continue
    const baseStart = Math.min(...raws.map((r) => r.baseStart))
    const baseEnd = Math.max(...raws.map((r) => r.baseEnd))
    out.push({ ...s, baseStart, baseEnd })
  }
  return out
}

/**
 * After a rename, move, trash or protect has already succeeded: rejects the reviews at those
 * paths. A failure is logged without its message (it may carry file content) and never
 * turns the op that succeeded into an error.
 */
export async function rejectFilesAfterOp(
  store: Pick<ReviewStore, 'rejectFiles'>,
  root: string,
  relPaths: string[]
): Promise<void> {
  try {
    await store.rejectFiles(root, relPaths)
  } catch (err) {
    console.error(
      'Rejecting reviews after a file change failed:',
      err instanceof Error ? err.name : typeof err
    )
  }
}

export function createReviewStore(deps: {
  access?: (root: string) => AiAccess
  events: ReviewStoreEvents
}): ReviewStore {
  const accessFor = deps.access ?? createAiAccess
  const { events } = deps
  const reviews = new Map<string, Review>()
  const lastAccepts = new Map<string, LastAccept>()
  let dirty = false

  function canonical(root: string, relPath: string): string {
    try {
      return accessFor(root).canonicalize(relPath)
    } catch {
      return relPath
    }
  }

  function bump(r: Review): void {
    r.version++
    dirty = true
  }

  function tallyFor(r: Review, chatId: string): { accepted: number; rejected: number } {
    let t = r.tally.get(chatId)
    if (!t) {
      t = { accepted: 0, rejected: 0 }
      r.tally.set(chatId, t)
    }
    return t
  }

  function count(r: Review, spots: Spot[], field: 'accepted' | 'rejected'): void {
    for (const s of spots) for (const w of s.owners) tallyFor(r, w)[field]++
  }

  /**
   * Sends one final status to every chat with nothing left waiting; drops an
   * empty review. A chat none of whose spots landed (0 accepts) is 'rejected'.
   */
  function settle(r: Review): Map<string, ChangeStatus> {
    const sent = new Map<string, ChangeStatus>()
    for (const [chatId, t] of [...r.tally]) {
      if (r.spots.some((s) => s.owners.includes(chatId))) continue
      const status: ChangeStatus =
        t.accepted === 0 ? 'rejected' : t.rejected === 0 ? 'accepted' : 'partly-accepted'
      r.tally.delete(chatId)
      sent.set(chatId, status)
      events.chatStatus(r.root, chatId, r.relPath, r.id, status)
    }
    if (r.spots.length === 0) reviews.delete(keyOf(r.root, r.relPath))
    dirty = true
    return sent
  }

  function fail(r: Review, error: string): void {
    r.failed = error
    reviews.delete(keyOf(r.root, r.relPath))
    dirty = true
    for (const chatId of r.tally.keys())
      events.chatStatus(r.root, chatId, r.relPath, r.id, 'failed', error)
    r.tally.clear()
  }

  function createSpots(r: Review, chatId: string | null): Spot[] {
    const owners = r.spots[0] ? [...r.spots[0].owners] : []
    if (chatId !== null && !owners.includes(chatId)) owners.push(chatId)
    return [
      { id: 's0', baseStart: 0, baseEnd: 0, removed: [], added: splitBlocks(r.proposed), owners }
    ]
  }

  /** Spots base → proposed; `old` must already be placed against the current base. */
  function respot(r: Review, old: Spot[], chatId: string | null): void {
    if (r.kind === 'create') {
      r.spots = r.proposed === '' && chatId === null ? [] : createSpots(r, chatId)
      return
    }
    r.spots = carryOwners(old, findSpots(splitBlocks(r.base), splitBlocks(r.proposed)), chatId)
  }

  /** Re-reads the file. False when the review ended (as failed). */
  async function sync(r: Review): Promise<boolean> {
    const access = accessFor(r.root)
    if (r.kind === 'create') {
      const exists = await access.read(r.relPath).then(
        () => true,
        () => false
      )
      if (exists) fail(r, FILE_EXISTS)
      return !exists
    }
    let now: string
    try {
      now = (await access.read(r.relPath)).content
    } catch {
      fail(r, CHANGED_SINCE_PROPOSAL)
      return false
    }
    if (now === r.base) return true
    const oldBase = splitBlocks(r.base)
    const newBase = splitBlocks(now)
    const rebased = rebaseSpots(oldBase, r.spots, newBase)
    if (!rebased) {
      fail(r, CHANGED_SINCE_PROPOSAL)
      return false
    }
    const placed = translate(oldBase, r.spots, newBase)
    r.base = now
    r.proposed = joinBlocks(rebased)
    respot(r, placed, null)
    bump(r)
    settle(r)
    return reviews.get(keyOf(r.root, r.relPath)) === r
  }

  function find(root: string, relPath: string, version: number): Review {
    const r = reviews.get(keyOf(root, canonical(root, relPath)))
    if (!r || r.version !== version) throw new Error(STALE_REVIEW)
    return r
  }

  function pick(r: Review, spot: string): Spot[] {
    if (spot === 'all') return [...r.spots]
    const s = r.spots.find((x) => x.id === spot)
    if (!s) throw new Error(STALE_REVIEW)
    return [s]
  }

  async function acceptOne(
    root: string,
    relPath: string,
    version: number,
    spot: string
  ): Promise<void> {
    const r = find(root, relPath, version)
    pick(r, spot)
    const seen = r.spots.map((s) => ({ ...s }))
    if (!(await sync(r))) throw new Error(r.failed ?? STALE_REVIEW)
    // A rebase that changed what the writer saw sends them back to look again.
    if (r.version !== version && !sameSpots(seen, r.spots)) throw new Error(STALE_REVIEW)
    const chosen = pick(r, spot)
    const access = accessFor(root)
    const all = chosen.length === r.spots.length
    const text = all
      ? r.proposed
      : joinBlocks(applySpots(splitBlocks(r.base), r.spots, (s) => s === chosen[0]))
    try {
      if (r.kind === 'create') await access.create(r.relPath, text)
      else await access.write(r.relPath, text)
    } catch (err) {
      fail(r, err instanceof Error ? err.message : String(err))
      throw err
    }
    events.fileWritten(root, r.relPath)
    const key = keyOf(root, r.relPath)
    if (r.kind === 'edit') {
      const owners = new Map<string, number>()
      for (const s of chosen) for (const w of s.owners) owners.set(w, (owners.get(w) ?? 0) + 1)
      lastAccepts.set(key, {
        root,
        relPath: r.relPath,
        before: r.base,
        after: text,
        owners,
        review: r
      })
    }
    count(r, chosen, 'accepted')
    if (all) {
      r.spots = []
    } else {
      // The other spots shift by the accepted spot's change in length.
      const s = chosen[0]
      const delta = s.added.length - s.removed.length
      const placed = r.spots
        .filter((x) => x !== s)
        .map((x) =>
          x.baseStart >= s.baseEnd
            ? { ...x, baseStart: x.baseStart + delta, baseEnd: x.baseEnd + delta }
            : x
        )
      r.base = text
      respot(r, placed, null)
    }
    bump(r)
    settle(r)
  }

  function rejectSpots(r: Review, chosen: Spot[]): void {
    count(r, chosen, 'rejected')
    if (chosen.length === r.spots.length || r.kind === 'create') {
      r.spots = []
    } else {
      r.proposed = joinBlocks(
        applySpots(splitBlocks(r.base), r.spots, (s) => !chosen.includes(s as Spot))
      )
      respot(
        r,
        r.spots.filter((s) => !chosen.includes(s)),
        null
      )
    }
    bump(r)
    settle(r)
  }

  async function undoOne(root: string, relPath: string): Promise<void> {
    const key = keyOf(root, canonical(root, relPath))
    const last = lastAccepts.get(key)
    if (!last) throw new Error(UNDO_UNAVAILABLE)
    const access = accessFor(root)
    const now = await access.read(last.relPath).then(
      (d) => d.content,
      () => null
    )
    lastAccepts.delete(key)
    dirty = true
    if (now !== last.after) throw new Error(UNDO_UNAVAILABLE)
    await access.write(last.relPath, last.before)
    events.fileWritten(root, last.relPath)
    // Only the review that Accept came from can still hold this chat's waiting spots.
    const live = reviews.get(key)
    const r = live === last.review ? live : undefined
    for (const [chatId, n] of last.owners) {
      const t = r?.tally.get(chatId)
      if (r && t && r.spots.some((s) => s.owners.includes(chatId)))
        t.accepted = Math.max(0, t.accepted - n)
      else events.chatStatus(root, chatId, last.relPath, last.review.id, 'undone')
    }
    if (live) await sync(live)
  }

  let queue: Promise<unknown> = Promise.resolve()
  function run<T>(op: () => Promise<T>): Promise<T> {
    const next = queue.then(async () => {
      dirty = false
      try {
        return await op()
      } finally {
        if (dirty) events.changed()
      }
    })
    queue = next.catch(() => undefined)
    return next
  }

  function under(relPath: string, paths: string[]): boolean {
    return paths.some((p) => relPath === p || relPath.startsWith(p.endsWith('/') ? p : `${p}/`))
  }

  return {
    /**
     * read() of a file under review returns the proposed text with the file's
     * current mtime (0 for a new file). It reads in-memory state as it stands,
     * without syncing; proposeEdit syncs with disk before building on it.
     */
    overlay(root, access) {
      const proposedFor = (relPath: string): Review | undefined => {
        try {
          return reviews.get(keyOf(root, access.canonicalize(relPath)))
        } catch {
          return undefined
        }
      }
      return {
        canonicalize: (p) => access.canonicalize(p),
        list: () => access.list(),
        async read(p) {
          const r = proposedFor(p)
          if (r?.kind === 'create') return { content: r.proposed, mtimeMs: 0 }
          const doc = await access.read(p)
          return r ? { ...doc, content: r.proposed } : doc
        },
        checkWrite: (p) => access.checkWrite(p),
        checkCreate: (p) => access.checkCreate(p),
        write: (p, c) => access.write(p, c),
        create: (p, c) => access.create(p, c)
      }
    },

    /** Syncs an existing review with disk first, then builds on its proposed text. */
    proposeEdit(root, access, chatId, relPath, edits) {
      return run(async () => {
        let r = reviews.get(keyOf(root, access.canonicalize(relPath)))
        if (r && !(await sync(r))) r = undefined
        const path =
          r?.kind === 'create'
            ? await access.checkCreate(relPath)
            : await access.checkWrite(relPath)
        const from = r ? r.proposed : (await access.read(path)).content
        const next = applyEdits(from, edits, path)
        if (next === from) throw new ProposalError(`That edit doesn't change ${path}`)
        if (!r) {
          r = {
            id: randomUUID(),
            root,
            relPath: path,
            kind: 'edit',
            base: from,
            proposed: from,
            version: 0,
            spots: [],
            tally: new Map()
          }
          reviews.set(keyOf(root, path), r)
        }
        tallyFor(r, chatId)
        r.proposed = next
        respot(r, r.spots, chatId)
        bump(r)
        const sent = settle(r)
        return {
          relPath: path,
          kind: r.kind,
          status: sent.get(chatId) ?? 'pending',
          reviewId: r.id
        }
      })
    },

    proposeCreate(root, access, chatId, relPath, content) {
      return run(async () => {
        const path = await access.checkCreate(relPath)
        const key = keyOf(root, path)
        const held = reviews.get(key)
        if (held && (await sync(held))) {
          throw new ProposalError(`A new file at ${path} is already waiting for review`)
        }
        const r: Review = {
          id: randomUUID(),
          root,
          relPath: path,
          kind: 'create',
          base: '',
          proposed: content,
          version: 0,
          spots: [],
          tally: new Map()
        }
        reviews.set(key, r)
        tallyFor(r, chatId)
        respot(r, [], chatId)
        bump(r)
        return { relPath: path, kind: 'create', status: 'pending', reviewId: r.id }
      })
    },

    get(root, relPath) {
      return run(async () => {
        const r = reviews.get(keyOf(root, canonical(root, relPath)))
        if (!r || !(await sync(r))) return null
        return {
          relPath: r.relPath,
          kind: r.kind,
          version: r.version,
          base: r.base,
          spots: r.spots.map((s) => ({ ...s, owners: [...s.owners] }))
        }
      })
    },

    accept(root, relPath, version, spot) {
      return run(() => acceptOne(root, relPath, version, spot))
    },

    reject(root, relPath, version, spot) {
      return run(async () => {
        const r = find(root, relPath, version)
        rejectSpots(r, pick(r, spot))
      })
    },

    rejectChat(root, chatId) {
      return run(async () => {
        for (const r of [...reviews.values()]) {
          if (r.root !== root) continue
          const mine = r.spots.filter((s) => s.owners.includes(chatId))
          if (mine.length > 0) rejectSpots(r, mine)
        }
      })
    },

    rejectFiles(root, relPaths) {
      return run(async () => {
        const paths = relPaths.flatMap((p) => [p, canonical(root, p)])
        for (const r of [...reviews.values()]) {
          if (r.root === root && under(r.relPath, paths)) rejectSpots(r, [...r.spots])
        }
        for (const [key, last] of [...lastAccepts]) {
          if (last.root === root && under(last.relPath, paths)) {
            lastAccepts.delete(key)
            dirty = true
          }
        }
      })
    },

    undo(root, relPath) {
      return run(() => undoOne(root, relPath))
    },

    state(root) {
      const out: ReviewSummary[] = []
      for (const r of reviews.values()) {
        if (r.root !== root) continue
        const waitingByChat: Record<string, number> = {}
        for (const s of r.spots)
          for (const w of s.owners) waitingByChat[w] = (waitingByChat[w] ?? 0) + 1
        out.push({
          relPath: r.relPath,
          kind: r.kind,
          version: r.version,
          waiting: r.spots.length,
          waitingByChat
        })
      }
      const byPath = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)
      out.sort((a, b) => byPath(a.relPath, b.relPath))
      const undoable = [...lastAccepts.values()]
        .filter((l) => l.root === root)
        .map((l) => ({ relPath: l.relPath, reviewId: l.review.id }))
      return { reviews: out, undoable: undoable.sort((a, b) => byPath(a.relPath, b.relPath)) }
    },

    /**
     * Drops everything now, and again on the queue once ops already queued
     * have run, so an op in flight can't leave a review behind.
     */
    clear() {
      const drop = (): boolean => {
        if (reviews.size + lastAccepts.size === 0) return false
        reviews.clear()
        lastAccepts.clear()
        return true
      }
      if (drop()) events.changed()
      void run(async () => {
        if (drop()) dirty = true
      })
    }
  }
}
