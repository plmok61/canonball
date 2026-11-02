import { describe, expect, it } from 'vitest'
import type { ReviewView } from '../../../shared/reviews'
import { buildReviewDoc } from './reviewDoc'

const toNodes = (md: string): { type: string; content: { type: string; text: string }[] }[] =>
  md
    .split(/\n\n+/)
    .filter((t) => t.trim())
    .map((t) => ({ type: 'paragraph', content: [{ type: 'text', text: t.trim() }] }))
const texts = (doc: { content?: { content?: { text?: string }[] }[] }): (string | undefined)[] =>
  doc.content!.map((n) => n.content![0].text)

describe('buildReviewDoc', () => {
  it('marks removed then added nodes per spot', () => {
    const view: ReviewView = {
      relPath: 'a.md',
      kind: 'edit',
      version: 1,
      base: 'a\n\nb\n',
      spots: [{ id: 's0', baseStart: 1, baseEnd: 2, removed: ['b\n'], added: ['B\n'], owners: [] }]
    }
    const { doc, marks } = buildReviewDoc(view, toNodes)
    expect(texts(doc)).toEqual(['a', 'b', 'B'])
    expect(marks).toEqual([
      { node: 1, kind: 'del', spotId: 's0', spotIndex: 0, last: false },
      { node: 2, kind: 'add', spotId: 's0', spotIndex: 0, last: true }
    ])
  })

  it('keeps unchanged text between spots', () => {
    const view: ReviewView = {
      relPath: 'a.md',
      kind: 'edit',
      version: 1,
      base: 'a\n\nb\n\nc\n\nd\n',
      spots: [
        { id: 's0', baseStart: 1, baseEnd: 1, removed: [], added: ['x\n\n'], owners: [] },
        { id: 's1', baseStart: 3, baseEnd: 4, removed: ['d\n'], added: [], owners: [] }
      ]
    }
    const { doc, marks } = buildReviewDoc(view, toNodes)
    expect(texts(doc)).toEqual(['a', 'x', 'b', 'c', 'd'])
    expect(marks.map((m) => [m.node, m.kind, m.spotIndex, m.last])).toEqual([
      [1, 'add', 0, true],
      [4, 'del', 1, true]
    ])
  })

  it('leaves out unchanged front matter', () => {
    const view: ReviewView = {
      relPath: 'a.md',
      kind: 'edit',
      version: 1,
      base: '---\nt: 1\n---\n\na\n',
      spots: []
    }
    expect(texts(buildReviewDoc(view, toNodes).doc)).toEqual(['a'])
  })

  it('shows changed front matter as one paragraph', () => {
    const view: ReviewView = {
      relPath: 'a.md',
      kind: 'edit',
      version: 1,
      base: '---\nt: 1\n---\n\na\n',
      spots: [
        {
          id: 's0',
          baseStart: 0,
          baseEnd: 1,
          removed: ['---\nt: 1\n---\n'],
          added: ['---\nt: 2\n---\n'],
          owners: []
        }
      ]
    }
    const { doc, marks } = buildReviewDoc(view, toNodes)
    expect(texts(doc)).toEqual([
      'Properties at the top of the file',
      'Properties at the top of the file',
      'a'
    ])
    expect(marks.map((m) => m.kind)).toEqual(['del', 'add'])
  })

  it('does not drop prose after a top scene break', () => {
    const base = '---\n\nShe ran.\n\n---\n\nLater.\n'
    const { doc } = buildReviewDoc(
      { relPath: 'a.md', kind: 'edit', version: 1, base, spots: [] },
      toNodes
    )
    expect(texts(doc).join(' ')).toContain('She ran.')
  })

  it('shows a placeholder when a spot has no nodes', () => {
    const view: ReviewView = {
      relPath: 'a.md',
      kind: 'edit',
      version: 1,
      base: 'a\n\n\n\nb\n',
      spots: [{ id: 's0', baseStart: 1, baseEnd: 1, removed: [], added: ['\n'], owners: [] }]
    }
    const { doc, marks } = buildReviewDoc(view, (md) => (md.trim() === '' ? [] : toNodes(md)))
    expect(texts(doc)).toContain('Change not shown')
    expect(marks).toEqual([{ node: 1, kind: 'add', spotId: 's0', spotIndex: 0, last: true }])
  })
})
