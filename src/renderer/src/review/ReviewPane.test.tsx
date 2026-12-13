// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi, type Mock } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { STALE_REVIEW, type ReviewView } from '../../../shared/reviews'
import { ReviewPane } from './ReviewPane'

beforeAll(() => {
  const rect = {
    x: 0,
    y: 0,
    width: 0,
    height: 0,
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    toJSON: () => ({})
  }
  Range.prototype.getBoundingClientRect = () => rect as DOMRect
  Range.prototype.getClientRects = () =>
    ({
      length: 0,
      item: () => null,
      [Symbol.iterator]: [][Symbol.iterator]
    }) as unknown as DOMRectList
  document.elementFromPoint = () => null
  Element.prototype.scrollIntoView = vi.fn()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const EDIT: ReviewView = {
  relPath: 'canon/mara.md',
  kind: 'edit',
  version: 1,
  base: '# Mara\n\nShe is **tall**.\n\nShe lives by the sea.\n',
  spots: [
    {
      id: 's0',
      baseStart: 1,
      baseEnd: 2,
      removed: ['She is **tall**.\n\n'],
      added: ['She is **short**.\n\n'],
      owners: []
    },
    { id: 's1', baseStart: 3, baseEnd: 3, removed: [], added: ['She has a dog.\n'], owners: [] }
  ]
}

function stub(
  view: ReviewView | null = EDIT
): Record<'getReview' | 'acceptChange' | 'rejectChange', Mock> {
  const api = {
    getReview: vi.fn().mockResolvedValue(view),
    acceptChange: vi.fn().mockResolvedValue(undefined),
    rejectChange: vi.fn().mockResolvedValue(undefined)
  }
  ;(window as unknown as { canonball: object }).canonball = api
  return api
}

describe('ReviewPane', () => {
  it('shows the count and whole-file buttons', async () => {
    stub()
    render(<ReviewPane root="/p" relPath="canon/mara.md" version={1} />)
    expect(await screen.findByText('AI suggested 2 changes to this file')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Accept all' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Reject all' })).toBeInTheDocument()
  })

  it('accepting one spot sends only its id and version', async () => {
    const api = stub()
    render(<ReviewPane root="/p" relPath="canon/mara.md" version={1} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Accept change 2' }))
    expect(api.acceptChange).toHaveBeenCalledWith('/p', 'canon/mara.md', 1, 's1')
  })

  it('rejecting one spot sends its id', async () => {
    const api = stub()
    render(<ReviewPane root="/p" relPath="canon/mara.md" version={1} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Reject change 1' }))
    expect(api.rejectChange).toHaveBeenCalledWith('/p', 'canon/mara.md', 1, 's0')
  })

  it('Reject all and Accept all send all', async () => {
    const api = stub()
    render(<ReviewPane root="/p" relPath="canon/mara.md" version={1} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Reject all' }))
    expect(api.rejectChange).toHaveBeenCalledWith('/p', 'canon/mara.md', 1, 'all')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Accept all' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: 'Accept all' }))
    expect(api.acceptChange).toHaveBeenCalledWith('/p', 'canon/mara.md', 1, 'all')
  })

  it('disables every button while a decision is in flight', async () => {
    const api = stub()
    let done: () => void = () => {}
    api.acceptChange.mockReturnValue(new Promise<void>((r) => (done = r)))
    render(<ReviewPane root="/p" relPath="canon/mara.md" version={1} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Accept change 1' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Accept all' })).toBeDisabled())
    expect(screen.getByRole('button', { name: 'Reject all' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Accept change 2' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Reject change 2' })).toBeDisabled()
    done()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Accept all' })).toBeEnabled())
  })

  it('does not jump back to the first change after a decision', async () => {
    const api = stub()
    const scroll = vi.fn()
    Element.prototype.scrollIntoView = scroll
    render(<ReviewPane root="/p" relPath="canon/mara.md" version={1} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Accept change 2' }))
    await waitFor(() => expect(api.getReview).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Accept all' })).toBeEnabled())
    expect(scroll).toHaveBeenCalledTimes(1)
  })

  it('shows buttons on the Change not shown placeholder', async () => {
    const api = stub({
      ...EDIT,
      spots: [{ id: 's0', baseStart: 1, baseEnd: 1, removed: [], added: ['\n'], owners: [] }]
    })
    render(<ReviewPane root="/p" relPath="canon/mara.md" version={1} />)
    expect(await screen.findByText(/Change not shown/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Accept change 1' }))
    expect(api.acceptChange).toHaveBeenCalledWith('/p', 'canon/mara.md', 1, 's0')
    expect(screen.getByRole('button', { name: 'Reject change 1' })).toBeInTheDocument()
  })

  it('marks removed and added text', async () => {
    stub()
    const { container } = render(<ReviewPane root="/p" relPath="canon/mara.md" version={1} />)
    await screen.findByRole('button', { name: 'Accept change 2' })
    expect(container.querySelectorAll('.cb-review-del')).toHaveLength(1)
    expect(container.querySelectorAll('.cb-review-add')).toHaveLength(2)
  })

  it('never shows markdown syntax', async () => {
    stub()
    const { container } = render(<ReviewPane root="/p" relPath="canon/mara.md" version={1} />)
    await screen.findByRole('button', { name: 'Accept change 2' })
    expect(container.textContent).not.toMatch(/\*\*|^#/m)
  })

  it('a new file has one Accept and no per-spot buttons', async () => {
    const api = stub({
      relPath: 'notes/new.md',
      kind: 'create',
      version: 3,
      base: '',
      spots: [
        {
          id: 's0',
          baseStart: 0,
          baseEnd: 0,
          removed: [],
          added: ['# New\n\nHello.\n'],
          owners: []
        }
      ]
    })
    const { container } = render(<ReviewPane root="/p" relPath="notes/new.md" version={3} />)
    expect(await screen.findByText('AI suggested this new file')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /change 1/ })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Accept all' })).toBeNull()
    expect(container.querySelectorAll('.cb-review-spot-buttons')).toHaveLength(0)
    fireEvent.click(screen.getByRole('button', { name: 'Accept' }))
    expect(api.acceptChange).toHaveBeenCalledWith('/p', 'notes/new.md', 3, 'all')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Reject' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }))
    expect(api.rejectChange).toHaveBeenCalledWith('/p', 'notes/new.md', 3, 'all')
  })

  it('says 1 change in the singular', async () => {
    stub({ ...EDIT, spots: [EDIT.spots[1]] })
    render(<ReviewPane root="/p" relPath="canon/mara.md" version={1} />)
    expect(await screen.findByText('AI suggested 1 change to this file')).toBeInTheDocument()
  })

  it('shows an IPC error in an alert', async () => {
    const api = stub()
    api.acceptChange.mockRejectedValue(new Error('Disk is full'))
    render(<ReviewPane root="/p" relPath="canon/mara.md" version={1} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Accept all' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Disk is full')
  })

  it('refetches silently on a stale review', async () => {
    const api = stub()
    api.acceptChange.mockRejectedValue(new Error(STALE_REVIEW))
    render(<ReviewPane root="/p" relPath="canon/mara.md" version={1} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Accept all' }))
    await waitFor(() => expect(api.getReview).toHaveBeenCalledTimes(2))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('refetches when the version changes', async () => {
    const api = stub()
    const { rerender } = render(<ReviewPane root="/p" relPath="canon/mara.md" version={1} />)
    await screen.findByText('AI suggested 2 changes to this file')
    rerender(<ReviewPane root="/p" relPath="canon/mara.md" version={2} />)
    await waitFor(() => expect(api.getReview).toHaveBeenCalledTimes(2))
  })

  it('arrows move to the next change and focus its Accept button', async () => {
    stub()
    render(<ReviewPane root="/p" relPath="canon/mara.md" version={1} />)
    await screen.findByRole('button', { name: 'Accept change 2' })
    fireEvent.click(screen.getByRole('button', { name: 'Next change' }))
    expect(screen.getByRole('button', { name: 'Accept change 2' })).toHaveFocus()
    fireEvent.click(screen.getByRole('button', { name: 'Previous change' }))
    expect(screen.getByRole('button', { name: 'Accept change 1' })).toHaveFocus()
  })
})
