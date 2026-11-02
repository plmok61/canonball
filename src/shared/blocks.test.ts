import { describe, expect, it } from 'vitest'
import {
  applySpots,
  carryOwners,
  findSpots,
  joinBlocks,
  rebaseSpots,
  splitBlocks,
  type RawSpot,
  type Spot
} from './blocks'

describe('splitBlocks', () => {
  it('round-trips exactly', () => {
    for (const md of [
      '',
      'a',
      'a\n\nb\n',
      '# H\ntext\n\n- one\n- two\n\n\n* * *\n',
      '---\ntitle: x\n\nnote: y\n---\nbody'
    ])
      expect(joinBlocks(splitBlocks(md))).toBe(md)
  })
  it('splits paragraphs at blank lines, keeping the separator on the earlier block', () => {
    expect(splitBlocks('a\nb\n\nc\n')).toEqual(['a\nb\n\n', 'c\n'])
  })
  it('makes each list item and heading its own block', () => {
    expect(splitBlocks('- one\n- two\n# H\n1. x\n')).toEqual([
      '- one\n',
      '- two\n',
      '# H\n',
      '1. x\n'
    ])
  })
  it('keeps leading front matter as one block even with blank lines inside', () => {
    expect(splitBlocks('---\na: 1\n\nb: 2\n---\nbody\n')).toEqual([
      '---\na: 1\n\nb: 2\n---\n',
      'body\n'
    ])
  })
})

describe('splitBlocks front matter', () => {
  it('keeps real YAML front matter as one block', () => {
    expect(splitBlocks('---\ntitle: x\n---\n\nText\n')[0]).toBe('---\ntitle: x\n---\n')
  })
  it('does not treat a scene break at the top as front matter', () => {
    const md = '---\n\nShe ran.\n\n---\n\nLater.\n'
    const blocks = splitBlocks(md)
    expect(blocks.join('')).toBe(md)
    expect(blocks[0]).not.toContain('She ran.')
  })
})

describe('findSpots', () => {
  it('groups a run of changed blocks into one spot', () => {
    const base = splitBlocks('a\n\nb\n\nc\n\nd\n')
    const next = splitBlocks('a\n\nB\n\nC\n\nd\n')
    expect(findSpots(base, next)).toEqual([
      { baseStart: 1, baseEnd: 3, removed: ['b\n\n', 'c\n\n'], added: ['B\n\n', 'C\n\n'] }
    ])
  })
  it('reports a pure insertion with baseStart === baseEnd', () => {
    expect(findSpots(['a\n\n', 'c\n'], ['a\n\n', 'b\n\n', 'c\n'])).toEqual([
      { baseStart: 1, baseEnd: 1, removed: [], added: ['b\n\n'] }
    ])
  })
})

it('applySpots keeps only the chosen spots', () => {
  const base = splitBlocks('a\n\nb\n\nc\n')
  const spots = findSpots(base, splitBlocks('A\n\nb\n\nC\n'))
  expect(joinBlocks(applySpots(base, spots, (_s, i) => i === 1))).toBe('a\n\nb\n\nC\n')
})

describe('rebaseSpots', () => {
  const base = splitBlocks('* * *\n\nYes.\n\nShe left.\n\n* * *\n\nYes.\n')
  const spots = findSpots(
    base,
    splitBlocks('* * *\n\nYes.\n\nShe left at dawn.\n\n* * *\n\nYes.\n')
  )
  it('re-applies a spot by its neighbours when the writer added text elsewhere', () => {
    const moved = splitBlocks('Intro.\n\n* * *\n\nYes.\n\nShe left.\n\n* * *\n\nYes.\n')
    expect(joinBlocks(rebaseSpots(base, spots, moved)!)).toBe(
      'Intro.\n\n* * *\n\nYes.\n\nShe left at dawn.\n\n* * *\n\nYes.\n'
    )
  })
  it('returns null when the spot with its neighbours is no longer found exactly once', () => {
    const changed = splitBlocks('* * *\n\nYes.\n\nShe stayed.\n\n* * *\n\nYes.\n')
    expect(rebaseSpots(base, spots, changed)).toBeNull()
  })
  it('returns null when the needle appears twice (the writer duplicated the section)', () => {
    const b = splitBlocks('a\n\nb\n\nc\n\nd\n')
    const s = findSpots(b, splitBlocks('a\n\nB\n\nc\n\nd\n'))
    expect(rebaseSpots(b, s, splitBlocks('a\n\nb\n\nc\n\na\n\nb\n\nc\n\nd\n'))).toBeNull()
  })
  it('lands a spot on its own copy of a repeated block, chosen by neighbours', () => {
    const b = splitBlocks('x\n\nYes.\n\nmid\n\nYes.\n\ny\n')
    const s = findSpots(b, splitBlocks('x\n\nYes!\n\nmid\n\nYes.\n\ny\n'))
    const moved = splitBlocks('Intro.\n\nx\n\nYes.\n\nmid\n\nYes.\n\ny\n')
    expect(joinBlocks(rebaseSpots(b, s, moved)!)).toBe('Intro.\n\nx\n\nYes!\n\nmid\n\nYes.\n\ny\n')
  })
  it('still rebases a spot on the last block after the writer appended a paragraph', () => {
    const b = splitBlocks('a\n\nb\n')
    const s = findSpots(b, splitBlocks('a\n\nB\n'))
    const moved = splitBlocks('a\n\nb\n\nnew\n')
    expect(joinBlocks(rebaseSpots(b, s, moved)!)).toBe('a\n\nB\n\nnew\n')
  })
  it('gives the added block the separator of the block it replaces', () => {
    const b = ['a\n\n', 'x']
    const s = [{ baseStart: 1, baseEnd: 2, removed: ['x'], added: ['y'] }]
    expect(rebaseSpots(b, s, ['a\n\n', 'x\n\n', 'z\n'])).toEqual(['a\n\n', 'y\n\n', 'z\n'])
  })
  it('still rebases a spot on the first block after the writer added a paragraph at the start', () => {
    const b = splitBlocks('a\n\nb\n')
    const s = findSpots(b, splitBlocks('A\n\nb\n'))
    const moved = splitBlocks('intro\n\na\n\nb\n')
    expect(joinBlocks(rebaseSpots(b, s, moved)!)).toBe('intro\n\nA\n\nb\n')
  })
  it('rebases several spots at once', () => {
    const b = splitBlocks('a\n\nb\n\nc\n\nd\n\ne\n')
    const s = findSpots(b, splitBlocks('a\n\nB\n\nc\n\nD\n\ne\n'))
    const moved = splitBlocks('x\n\na\n\nb\n\nc\n\nd\n\ne\n')
    expect(joinBlocks(rebaseSpots(b, s, moved)!)).toBe('x\n\na\n\nB\n\nc\n\nD\n\ne\n')
  })
  it('returns null when two spots match the same blocks', () => {
    const b = ['a\n\n', 'b\n\n', 'c\n']
    const spot = { baseStart: 1, baseEnd: 2, removed: ['b\n\n'], added: ['B\n\n'] }
    expect(rebaseSpots(b, [spot, { ...spot, added: ['Z\n\n'] }], b)).toBeNull()
  })
  it('places a pure insertion between its neighbours', () => {
    const b = ['a\n\n', 'c\n']
    const s = findSpots(b, ['a\n\n', 'b\n\n', 'c\n'])
    expect(rebaseSpots(b, s, ['x\n\n', 'a\n\n', 'c\n'])).toEqual(['x\n\n', 'a\n\n', 'b\n\n', 'c\n'])
  })
})

describe('carryOwners', () => {
  it('keeps owners of unchanged spots and adds the chat to new or changed ones', () => {
    const old: Spot[] = [
      { id: 's0', baseStart: 0, baseEnd: 1, removed: ['a\n\n'], added: ['A\n\n'], owners: ['c1'] }
    ]
    const next: RawSpot[] = [old[0], { baseStart: 2, baseEnd: 3, removed: ['c\n'], added: ['C\n'] }]
    expect(carryOwners(old, next, 'c2').map((s) => [s.id, s.owners])).toEqual([
      ['s0', ['c1']],
      ['s1', ['c2']]
    ])
  })
  it('merges owners when a new edit grows an existing spot', () => {
    const old: Spot[] = [
      { id: 's0', baseStart: 1, baseEnd: 2, removed: ['b\n\n'], added: ['B\n\n'], owners: ['c1'] }
    ]
    const next: RawSpot[] = [
      { baseStart: 1, baseEnd: 3, removed: ['b\n\n', 'c\n'], added: ['B\n\n', 'C\n'] }
    ]
    expect(carryOwners(old, next, 'c2')[0].owners).toEqual(['c1', 'c2'])
  })
})
