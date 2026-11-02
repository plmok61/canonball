export type ChangeStatus =
  'pending' | 'accepted' | 'rejected' | 'partly-accepted' | 'failed' | 'undone'

export interface FileChange {
  relPath: string
  kind: 'edit' | 'create'
  status: ChangeStatus
  error?: string
}

export const STATUS_LABEL: Record<ChangeStatus, string> = {
  pending: 'Waiting',
  accepted: 'Accepted',
  rejected: 'Rejected',
  'partly-accepted': 'Partly accepted',
  failed: 'Failed',
  undone: 'Undone'
}

export const NO_LONGER_AVAILABLE = 'No longer available'
export const EXPIRED_PROPOSAL = 'This suggestion is no longer available. Ask the AI again.'
export const CHANGED_SINCE_PROPOSAL =
  'This file changed after the AI suggested the edit. Ask again for a fresh suggestion.'

const STATUSES: readonly string[] = Object.keys(STATUS_LABEL)
const LEGACY_STATUSES: readonly string[] = ['pending', 'accepted', 'rejected', 'failed']

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x)
}

function build(x: Record<string, unknown>, statuses: readonly string[]): FileChange | null {
  if (x.kind !== 'edit' && x.kind !== 'create') return null
  if (typeof x.relPath !== 'string' || x.relPath === '') return null
  if (typeof x.status !== 'string' || !statuses.includes(x.status)) return null
  const c: FileChange = { relPath: x.relPath, kind: x.kind, status: x.status as ChangeStatus }
  if (x.error !== undefined) {
    if (typeof x.error !== 'string') return null
    c.error = x.error
  }
  return c
}

export function parseFileChange(x: unknown): FileChange | null {
  return isRecord(x) ? build(x, STATUSES) : null
}

/** Old saved shape: { id, kind, relPath, before, after, status, error? }. */
export function fromLegacyProposal(x: unknown): FileChange | null {
  return isRecord(x) ? build(x, LEGACY_STATUSES) : null
}

export function addChange(list: FileChange[], c: FileChange): FileChange[] {
  const i = list.findIndex((x) => x.relPath === c.relPath)
  if (i === -1) return [...list, c]
  const out = list.slice()
  out[i] = c
  return out
}

export function changeNote(c: FileChange): string {
  const what = c.kind === 'edit' ? 'changes to' : 'a new file'
  return `[Suggested ${what} ${c.relPath}: ${STATUS_LABEL[c.status].toLowerCase()}]`
}

export function displayPath(relPath: string): string {
  return relPath.replace(/\.md$/, '')
}
