import { describe, expect, it } from 'vitest'
import { applyEdits, ProposalError } from './edits'

describe('applyEdits', () => {
  it('replaces unique text', () => {
    const out = applyEdits(
      'one two three',
      [
        { old_text: 'one', new_text: '1' },
        { old_text: 'three', new_text: '3' }
      ],
      'a.md'
    )
    expect(out).toBe('1 two 3')
  })

  it('reports text that is not found', () => {
    const run = (): string => applyEdits('abc', [{ old_text: 'zzz', new_text: 'y' }], 'a.md')
    expect(run).toThrow(ProposalError)
    expect(run).toThrow('old_text not found in a.md: "zzz"')
  })

  it('reports text that appears more than once', () => {
    expect(() => applyEdits('aa aa', [{ old_text: 'aa', new_text: 'b' }], 'a.md')).toThrow(
      'old_text appears 2 times in a.md; include more surrounding text'
    )
  })

  it('reports overlapping edits', () => {
    expect(() =>
      applyEdits(
        'abcdef',
        [
          { old_text: 'abcd', new_text: 'x' },
          { old_text: 'cdef', new_text: 'y' }
        ],
        'a.md'
      )
    ).toThrow('Edits overlap in a.md')
  })
})
