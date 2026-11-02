import { describe, expect, it } from 'vitest'
import {
  addChange,
  changeNote,
  displayPath,
  fromLegacyProposal,
  parseFileChange,
  STATUS_LABEL,
  type FileChange
} from './changes'

const ID = '123e4567-e89b-12d3-a456-426614174000'

describe('parseFileChange', () => {
  it('accepts valid shapes and rejects bad ones', () => {
    const c: FileChange = { relPath: 'a.md', kind: 'edit', status: 'failed', error: 'nope' }
    expect(parseFileChange(c)).toEqual(c)
    expect(parseFileChange({ relPath: 'a.md', kind: 'create', status: 'pending' })).toEqual({
      relPath: 'a.md',
      kind: 'create',
      status: 'pending'
    })
    expect(parseFileChange({ relPath: 'a.md', kind: 'edit', status: 'expired' })).toBeNull()
    expect(parseFileChange({ relPath: '', kind: 'edit', status: 'pending' })).toBeNull()
    expect(parseFileChange({ relPath: 'a.md', kind: 'delete', status: 'pending' })).toBeNull()
    expect(
      parseFileChange({ relPath: 'a.md', kind: 'edit', status: 'pending', error: 5 })
    ).toBeNull()
    expect(parseFileChange(null)).toBeNull()
  })
})

describe('review ids on a change', () => {
  it('keeps a review id and rejects a bad one', () => {
    const c: FileChange = { relPath: 'a.md', kind: 'edit', status: 'pending', reviewId: ID }
    expect(parseFileChange(c)).toEqual(c)
    expect(parseFileChange({ ...c, reviewId: 5 })).toBeNull()
    expect(parseFileChange({ ...c, reviewId: '' })).toBeNull()
  })
})

describe('fromLegacyProposal', () => {
  it('drops text and id', () => {
    expect(
      fromLegacyProposal({
        id: ID,
        kind: 'edit',
        relPath: 'notes/a.md',
        before: 'a',
        after: 'b',
        status: 'failed',
        error: 'nope'
      })
    ).toEqual({ relPath: 'notes/a.md', kind: 'edit', status: 'failed', error: 'nope' })
    expect(fromLegacyProposal({ kind: 'edit', relPath: 'a.md', status: 'bogus' })).toBeNull()
    expect(fromLegacyProposal('x')).toBeNull()
  })
})

describe('changeNote', () => {
  it('writes one note line per file for the model', () => {
    expect(changeNote({ relPath: 'canon/mara.md', kind: 'edit', status: 'partly-accepted' })).toBe(
      '[Suggested changes to canon/mara.md: partly accepted]'
    )
    expect(changeNote({ relPath: 'notes/x.md', kind: 'create', status: 'pending' })).toBe(
      '[Suggested a new file notes/x.md: waiting]'
    )
  })
})

describe('addChange', () => {
  it('keeps one entry per file, a later one replacing', () => {
    const a = { relPath: 'a.md', kind: 'edit', status: 'pending' } as const
    expect(addChange([a], { ...a })).toHaveLength(1)
    const out = addChange([a, { ...a, relPath: 'b.md' }], { ...a, status: 'accepted' })
    expect(out).toHaveLength(2)
    expect(out.find((c) => c.relPath === 'a.md')!.status).toBe('accepted')
  })
})

describe('labels and paths', () => {
  it('has a label per status', () => {
    expect(STATUS_LABEL.pending).toBe('Waiting')
    expect(STATUS_LABEL['partly-accepted']).toBe('Partly accepted')
  })
  it('displayPath strips .md', () => {
    expect(displayPath('notes/ideas.md')).toBe('notes/ideas')
    expect(displayPath('notes/a.txt')).toBe('notes/a.txt')
  })
})
