/** The AI's edit pairs, applied to a file's text. Pure: reads and writes nothing. */

export interface EditSpec {
  old_text: string
  new_text: string
}

export class ProposalError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ProposalError'
  }
}

/** Applies all edits to the original text together; each old_text must occur exactly once. */
export function applyEdits(text: string, edits: EditSpec[], relPath: string): string {
  const spans: { start: number; end: number; next: string }[] = []
  for (const e of edits) {
    const first = e.old_text === '' ? -1 : text.indexOf(e.old_text)
    if (first === -1) {
      throw new ProposalError(`old_text not found in ${relPath}: "${e.old_text.slice(0, 60)}"`)
    }
    let count = 0
    for (let i = first; i !== -1; i = text.indexOf(e.old_text, i + 1)) count++
    if (count > 1) {
      throw new ProposalError(
        `old_text appears ${count} times in ${relPath}; include more surrounding text`
      )
    }
    spans.push({ start: first, end: first + e.old_text.length, next: e.new_text })
  }
  spans.sort((a, b) => a.start - b.start)
  for (let i = 1; i < spans.length; i++) {
    if (spans[i].start < spans[i - 1].end) throw new ProposalError(`Edits overlap in ${relPath}`)
  }
  let out = ''
  let at = 0
  for (const s of spans) {
    out += text.slice(at, s.start) + s.next
    at = s.end
  }
  return out + text.slice(at)
}
