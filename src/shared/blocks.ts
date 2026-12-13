import { diffSeq } from './diff'

export interface RawSpot {
  baseStart: number
  baseEnd: number
  removed: string[]
  added: string[]
}
export interface Spot extends RawSpot {
  id: string
  owners: string[]
}

const BLOCK_START = /^\s*([-*+]|\d+[.)])\s|^#{1,6}\s/

function isBlank(line: string): boolean {
  return line.trim() === ''
}

/** Splits markdown into blocks; joining them gives back the exact input. */
export function splitBlocks(md: string): string[] {
  if (md === '') return []
  const lines = md.match(/[^\n]*\n|[^\n]+$/g) ?? []
  const blocks: string[] = []
  let cur = ''
  let curHasText = false
  let prevBlank = false
  let i = 0

  if (lines[0] === '---\n') {
    const close = lines.findIndex((l, k) => k > 0 && (l === '---\n' || l === '---'))
    const first = lines.slice(1, Math.max(close, 1)).find((l) => l.trim() !== '')
    if (close > 0 && first !== undefined && /^[A-Za-z0-9_-]+\s*:/.test(first)) {
      blocks.push(lines.slice(0, close + 1).join(''))
      i = close + 1
    }
  }

  for (; i < lines.length; i++) {
    const line = lines[i]
    const blank = isBlank(line)
    if (!blank && curHasText && (prevBlank || BLOCK_START.test(line))) {
      blocks.push(cur)
      cur = ''
      curHasText = false
    }
    cur += line
    if (!blank) curHasText = true
    prevBlank = blank
  }
  if (cur !== '') blocks.push(cur)
  return blocks
}

export function joinBlocks(blocks: string[]): string {
  return blocks.join('')
}

export function findSpots(base: string[], proposed: string[]): RawSpot[] {
  const spots: RawSpot[] = []
  let bi = 0
  let cur: RawSpot | null = null
  for (const d of diffSeq(base, proposed)) {
    if (d.kind === 'same') {
      cur = null
      bi++
      continue
    }
    if (!cur) {
      cur = { baseStart: bi, baseEnd: bi, removed: [], added: [] }
      spots.push(cur)
    }
    if (d.kind === 'del') {
      cur.removed.push(d.item)
      bi++
      cur.baseEnd = bi
    } else {
      cur.added.push(d.item)
    }
  }
  return spots
}

export function applySpots(
  base: string[],
  spots: RawSpot[],
  keep: (s: RawSpot, i: number) => boolean
): string[] {
  const out: string[] = []
  let pos = 0
  spots.forEach((s, i) => {
    out.push(...base.slice(pos, s.baseStart))
    out.push(...(keep(s, i) ? s.added : s.removed))
    pos = s.baseEnd
  })
  out.push(...base.slice(pos))
  return out
}

function trailing(s: string): string {
  return s.slice(s.trimEnd().length)
}

// Compared without trailing whitespace: a block at the end of a file gains a
// blank line when the writer types a paragraph after it.
function matchesAt(hay: string[], needle: string[], at: number): boolean {
  if (at < 0 || at + needle.length > hay.length) return false
  return needle.every((b, k) => hay[at + k].trimEnd() === b.trimEnd())
}

/**
 * Re-applies spots (made against oldBase) onto newBase, locating each by its
 * removed blocks plus one neighbour either side (a missing neighbour at the
 * file's edge is simply left out). Null when any spot is not
 * found exactly once, or two spots collide.
 */
export function rebaseSpots(
  oldBase: string[],
  spots: RawSpot[],
  newBase: string[]
): string[] | null {
  const found: { start: number; end: number; added: string[] }[] = []
  for (const s of spots) {
    const left = s.baseStart > 0 ? [oldBase[s.baseStart - 1]] : []
    const right = s.baseEnd < oldBase.length ? [oldBase[s.baseEnd]] : []
    const needle = [...left, ...s.removed, ...right]
    const hits: number[] = []
    // Only an empty needle (spot on an empty base) needs anchoring; otherwise
    // the exactly-once rule keeps the spot from landing on the wrong copy.
    const last = needle.length === 0 ? 0 : newBase.length - needle.length
    for (let at = 0; at <= last; at++) {
      if (matchesAt(newBase, needle, at)) hits.push(at)
    }
    if (hits.length !== 1) return null
    const start = hits[0] + left.length
    let added = s.added
    if (s.removed.length > 0 && added.length > 0) {
      const matched = newBase[start + s.removed.length - 1]
      const own = s.removed[s.removed.length - 1]
      if (trailing(matched) !== trailing(own)) {
        const lastAdded = added[added.length - 1]
        added = [...added.slice(0, -1), lastAdded.trimEnd() + trailing(matched)]
      }
    }
    found.push({ start, end: start + s.removed.length, added })
  }
  const sorted = [...found].sort((a, b) => a.start - b.start)
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i].start < sorted[i - 1].end) return null
  }
  const out = [...newBase]
  for (const f of sorted.reverse()) out.splice(f.start, f.end - f.start, ...f.added)
  return out
}

function sameBlocks(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i])
}

export function carryOwners(old: Spot[], next: RawSpot[], chatId: string | null): Spot[] {
  const used = new Set<number>()
  return next.map((n, idx) => {
    const exact = old.findIndex(
      (o, k) => !used.has(k) && sameBlocks(o.removed, n.removed) && sameBlocks(o.added, n.added)
    )
    let owners: string[]
    if (exact >= 0) {
      used.add(exact)
      owners = [...old[exact].owners]
    } else {
      owners = []
      for (const o of old) {
        if (o.baseStart <= n.baseEnd && n.baseStart <= o.baseEnd) {
          for (const w of o.owners) if (!owners.includes(w)) owners.push(w)
        }
      }
      if (chatId !== null && !owners.includes(chatId)) owners.push(chatId)
    }
    return { ...n, id: `s${idx}`, owners }
  })
}
