// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { FilesChanged } from './FilesChanged'
import type { FileChange } from '../../../shared/changes'
import type { ReviewState, ReviewSummary } from '../../../shared/reviews'

afterEach(cleanup)

const CHAT = '11111111-1111-4111-8111-111111111111'
const OTHER = '22222222-2222-4222-8222-222222222222'

const R1 = 'review-1'
const R2 = 'review-2'

const change = (over: Partial<FileChange> = {}): FileChange => ({
  relPath: 'canon/mara.md',
  kind: 'edit',
  status: 'pending',
  reviewId: R1,
  ...over
})

const review = (over: Partial<ReviewSummary> = {}): ReviewSummary => ({
  relPath: 'canon/mara.md',
  kind: 'edit',
  version: 1,
  waiting: 2,
  waitingByChat: { [CHAT]: 2 },
  ...over
})

const EMPTY: ReviewState = { reviews: [], undoable: [] }

function show(
  changes: FileChange[],
  reviewState: ReviewState = EMPTY
): { onReview: ReturnType<typeof vi.fn>; onUndo: ReturnType<typeof vi.fn> } {
  const onReview = vi.fn()
  const onUndo = vi.fn()
  render(
    <FilesChanged
      changes={changes}
      chatId={CHAT}
      reviewState={reviewState}
      onReview={onReview}
      onUndo={onUndo}
    />
  )
  return { onReview, onUndo }
}

const row = (name: string): HTMLElement => screen.getByText(name).closest('li') as HTMLElement

it('files changed shows Review for a waiting file and opens it', () => {
  const { onReview } = show([change()], { reviews: [review()], undoable: [] })
  expect(screen.getByText('1 file changed')).toBeInTheDocument()
  expect(screen.getByText('2 waiting')).toBeInTheDocument()
  expect(row('canon/mara')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Review' }))
  expect(onReview).toHaveBeenCalledWith('canon/mara.md')
})

it('counts several files and only this chat’s waiting changes', () => {
  show([change(), change({ relPath: 'notes/ideas.md', kind: 'create' })], {
    reviews: [
      review({ waiting: 5, waitingByChat: { [CHAT]: 2, [OTHER]: 3 } }),
      review({
        relPath: 'notes/ideas.md',
        kind: 'create',
        waiting: 1,
        waitingByChat: { [CHAT]: 1 }
      })
    ],
    undoable: []
  })
  expect(screen.getByText('2 files changed')).toBeInTheDocument()
  expect(screen.getByText('3 waiting')).toBeInTheDocument()
  expect(screen.getAllByRole('button', { name: 'Review' })).toHaveLength(2)
})

it('leaves out the waiting count when nothing waits', () => {
  show([change({ status: 'accepted' })])
  expect(screen.getByText('1 file changed')).toBeInTheDocument()
  expect(screen.queryByText(/waiting/)).toBeNull()
})

it('a pending entry with no live review shows No longer available', () => {
  show([change()])
  expect(within(row('canon/mara')).getByText('No longer available')).toBeInTheDocument()
  expect(screen.queryByRole('button')).toBeNull()
})

it('a pending entry whose review waits only on another chat shows No longer available', () => {
  show([change()], { reviews: [review({ waitingByChat: { [OTHER]: 2 } })], undoable: [] })
  expect(within(row('canon/mara')).getByText('No longer available')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Review' })).toBeNull()
  expect(screen.queryByText(/waiting/)).toBeNull()
})

it('shows Undo next to Accepted when the file is undoable', () => {
  const { onUndo } = show([change({ status: 'accepted' })], {
    reviews: [],
    undoable: [{ relPath: 'canon/mara.md', reviewId: R1 }]
  })
  expect(within(row('canon/mara')).getByText('Accepted')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
  expect(onUndo).toHaveBeenCalledWith('canon/mara.md')
})

it('shows Undo next to Partly accepted when the file is undoable', () => {
  show([change({ status: 'partly-accepted' })], {
    reviews: [],
    undoable: [{ relPath: 'canon/mara.md', reviewId: R1 }]
  })
  expect(within(row('canon/mara')).getByText('Partly accepted')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument()
})

it('shows Undo only on the row from the review the last Accept came from', () => {
  const { onUndo } = show(
    [change({ status: 'accepted' }), change({ status: 'accepted', reviewId: R2 })],
    { reviews: [], undoable: [{ relPath: 'canon/mara.md', reviewId: R2 }] }
  )
  const rows = screen.getAllByRole('listitem')
  expect(within(rows[0]).queryByRole('button', { name: 'Undo' })).toBeNull()
  fireEvent.click(within(rows[1]).getByRole('button', { name: 'Undo' }))
  expect(onUndo).toHaveBeenCalledWith('canon/mara.md')
})

it('a row saved before reviews had ids keeps Undo by path', () => {
  show([change({ status: 'accepted', reviewId: undefined })], {
    reviews: [],
    undoable: [{ relPath: 'canon/mara.md', reviewId: R2 }]
  })
  expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument()
})

it('no Undo once the file is no longer undoable', () => {
  show([change({ status: 'accepted' })])
  expect(screen.getByText('Accepted')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
})

it('shows Rejected and Undone without buttons', () => {
  show([change({ status: 'rejected' }), change({ relPath: 'notes/a.md', status: 'undone' })], {
    reviews: [],
    undoable: [
      { relPath: 'canon/mara.md', reviewId: R1 },
      { relPath: 'notes/a.md', reviewId: R1 }
    ]
  })
  expect(within(row('canon/mara')).getByText('Rejected')).toBeInTheDocument()
  expect(within(row('notes/a')).getByText('Undone')).toBeInTheDocument()
  expect(screen.queryByRole('button')).toBeNull()
})

it('a failed entry shows its error as an alert', () => {
  show([change({ status: 'failed', error: 'These changes moved on. Look again.' })])
  expect(within(row('canon/mara')).getByRole('alert')).toHaveTextContent(
    'These changes moved on. Look again.'
  )
})

it('a failed entry with no error says Failed', () => {
  show([change({ status: 'failed', error: '' })])
  expect(within(row('canon/mara')).getByRole('alert')).toHaveTextContent(/^Failed$/)
})
