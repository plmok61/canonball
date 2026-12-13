export interface DiffLine {
  kind: 'same' | 'add' | 'del'
  text: string
}
export type DiffRow = DiffLine | { kind: 'gap' }

const MAX_CELLS = 4_000_000

function splitLines(s: string): string[] {
  return s === '' ? [] : s.split('\n')
}

export function diffSeq<T>(
  a: T[],
  b: T[],
  eq: (x: T, y: T) => boolean = (x, y) => x === y
): { kind: 'same' | 'add' | 'del'; item: T }[] {
  let start = 0
  while (start < a.length && start < b.length && eq(a[start], b[start])) start++
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && eq(a[endA - 1], b[endB - 1])) {
    endA--
    endB--
  }
  const out: { kind: 'same' | 'add' | 'del'; item: T }[] = []
  for (let i = 0; i < start; i++) out.push({ kind: 'same', item: a[i] })

  const midA = a.slice(start, endA)
  const midB = b.slice(start, endB)
  const n = midA.length
  const m = midB.length
  if (n * m > MAX_CELLS || n === 0 || m === 0) {
    for (const t of midA) out.push({ kind: 'del', item: t })
    for (const t of midB) out.push({ kind: 'add', item: t })
  } else {
    // lcs[i][j] = LCS length of midA[i..] and midB[j..]
    const w = m + 1
    const lcs = new Uint32Array((n + 1) * w)
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        lcs[i * w + j] = eq(midA[i], midB[j])
          ? lcs[(i + 1) * w + j + 1] + 1
          : Math.max(lcs[(i + 1) * w + j], lcs[i * w + j + 1])
      }
    }
    let i = 0
    let j = 0
    while (i < n && j < m) {
      if (eq(midA[i], midB[j])) {
        out.push({ kind: 'same', item: midA[i] })
        i++
        j++
      } else if (lcs[(i + 1) * w + j] >= lcs[i * w + j + 1]) {
        out.push({ kind: 'del', item: midA[i++] })
      } else {
        out.push({ kind: 'add', item: midB[j++] })
      }
    }
    while (i < n) out.push({ kind: 'del', item: midA[i++] })
    while (j < m) out.push({ kind: 'add', item: midB[j++] })
  }

  for (let i = endA; i < a.length; i++) out.push({ kind: 'same', item: a[i] })
  return out
}

export function diffLines(before: string, after: string): DiffLine[] {
  return diffSeq(splitLines(before), splitLines(after)).map((d) => ({ kind: d.kind, text: d.item }))
}

export function collapseDiff(lines: DiffLine[], context = 2): DiffRow[] {
  const keep = new Array<boolean>(lines.length).fill(false)
  lines.forEach((l, i) => {
    if (l.kind === 'same') return
    for (let k = Math.max(0, i - context); k <= Math.min(lines.length - 1, i + context); k++) {
      keep[k] = true
    }
  })
  const rows: DiffRow[] = []
  let inGap = false
  lines.forEach((l, i) => {
    if (keep[i]) {
      rows.push(l)
      inGap = false
    } else if (!inGap) {
      rows.push({ kind: 'gap' })
      inGap = true
    }
  })
  return rows
}
