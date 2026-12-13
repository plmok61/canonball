// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useReviewState } from './useReviewState'

describe('useReviewState', () => {
  afterEach(() => {
    delete (window as unknown as { canonball?: unknown }).canonball
  })

  it('refetches when a review event arrives', async () => {
    let handler: (e: { kind: 'changed' }) => void = () => {}
    const off = vi.fn()
    const getReviewState = vi
      .fn()
      .mockResolvedValueOnce({ reviews: [], undoable: [] })
      .mockResolvedValueOnce({ reviews: [], undoable: ['a.md'] })
    ;(window as unknown as { canonball: unknown }).canonball = {
      getReviewState,
      onReviewEvent: (h: typeof handler) => {
        handler = h
        return off
      }
    }
    const { result, unmount } = renderHook(() => useReviewState('/p'))
    await waitFor(() => expect(getReviewState).toHaveBeenCalledTimes(1))
    act(() => handler({ kind: 'changed' }))
    await waitFor(() => expect(result.current.undoable).toEqual(['a.md']))
    expect(getReviewState).toHaveBeenCalledTimes(2)
    unmount()
    expect(off).toHaveBeenCalled()
  })

  it('ignores out-of-order responses and resets on root change', async () => {
    let handler: (e: { kind: 'changed' }) => void = () => {}
    const resolvers: ((v: unknown) => void)[] = []
    const getReviewState = vi.fn(() => new Promise((r) => resolvers.push(r)))
    ;(window as unknown as { canonball: unknown }).canonball = {
      getReviewState,
      onReviewEvent: (h: typeof handler) => {
        handler = h
        return () => {}
      }
    }
    const { result, rerender } = renderHook(({ root }) => useReviewState(root), {
      initialProps: { root: '/p' }
    })
    act(() => handler({ kind: 'changed' }))
    await act(async () => {
      resolvers[1]({ reviews: [], undoable: ['new'] })
      resolvers[0]({ reviews: [], undoable: ['old'] })
    })
    expect(result.current.undoable).toEqual(['new'])
    rerender({ root: '/q' })
    expect(result.current.undoable).toEqual([])
    await act(async () => {
      resolvers[2]({ reviews: [], undoable: ['q'] })
    })
    expect(result.current.undoable).toEqual(['q'])
  })
})
