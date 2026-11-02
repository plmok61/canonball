// @vitest-environment jsdom
import { afterEach, expect, it, vi, type Mock } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { History } from './History'
import type { ChatSummary } from '../../../shared/ai'
import type { ReviewState } from '../../../shared/reviews'

afterEach(cleanup)

const chats: ChatSummary[] = [
  { id: 'a', title: 'Mara’s family', updatedAt: '2026-10-01T00:00:00.000Z' },
  { id: 'c', title: 'Ship names', updatedAt: '2026-10-03T00:00:00.000Z' },
  { id: 'b', title: 'Harbor timeline', updatedAt: '2026-10-02T00:00:00.000Z' }
]
const none: ReviewState = { reviews: [], undoable: [] }
const waitingOnA: ReviewState = {
  reviews: [
    {
      relPath: 'canon/mara.md',
      kind: 'edit',
      version: 1,
      waiting: 1,
      waitingByChat: { a: 1, b: 0 }
    }
  ],
  undoable: []
}

const rows = (): string[] =>
  within(screen.getByRole('list', { name: 'Chat history' }))
    .queryAllByRole('listitem')
    .map((li) => within(li).getAllByRole('button')[0].textContent ?? '')

const show = (
  over: { reviewState?: ReviewState; onDelete?: Mock } = {}
): { onOpen: Mock; onDelete: Mock } => {
  const props = {
    summaries: chats,
    reviewState: none,
    onOpen: vi.fn(),
    onDelete: vi.fn().mockResolvedValue(undefined),
    ...over
  }
  render(<History {...props} />)
  return props
}

it('lists chats newest first and focuses the search box', () => {
  show()
  expect(rows()).toEqual(['Ship names', 'Harbor timeline', 'Mara’s family'])
  expect(screen.getByLabelText('Search chats')).toHaveFocus()
})

it('filters by title, case-insensitively', () => {
  show()
  fireEvent.change(screen.getByLabelText('Search chats'), { target: { value: 'mara' } })
  expect(rows()).toEqual(['Mara’s family'])
  fireEvent.change(screen.getByLabelText('Search chats'), { target: { value: 'SHIP' } })
  expect(rows()).toEqual(['Ship names'])
  fireEvent.change(screen.getByLabelText('Search chats'), { target: { value: 'nothing' } })
  expect(rows()).toEqual([])
  expect(screen.getByText('No chats found.')).toBeInTheDocument()
})

it('clicking a row opens that chat', () => {
  const p = show()
  fireEvent.click(screen.getByRole('button', { name: 'Harbor timeline' }))
  expect(p.onOpen).toHaveBeenCalledWith('b')
})

it('delete asks inline with the plain copy when nothing waits', async () => {
  const p = show({ reviewState: waitingOnA })
  fireEvent.click(screen.getByRole('button', { name: 'Delete Harbor timeline' }))
  expect(screen.getByText('Delete this chat?')).toBeInTheDocument()
  expect(p.onDelete).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
  await waitFor(() => expect(p.onDelete).toHaveBeenCalledWith('b'))
})

it('delete warns that waiting changes will be rejected', () => {
  show({ reviewState: waitingOnA })
  fireEvent.click(screen.getByRole('button', { name: 'Delete Mara’s family' }))
  expect(
    screen.getByText('Delete this chat? Its changes waiting for review will be rejected.')
  ).toBeInTheDocument()
})

it('Cancel closes the confirm without deleting', () => {
  const p = show()
  fireEvent.click(screen.getByRole('button', { name: 'Delete Ship names' }))
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(screen.queryByText('Delete this chat?')).toBeNull()
  expect(p.onDelete).not.toHaveBeenCalled()
})

it('shows a failed delete and keeps the row', async () => {
  show({ onDelete: vi.fn().mockRejectedValue(new Error('disk full')) })
  fireEvent.click(screen.getByRole('button', { name: 'Delete Ship names' }))
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('disk full')
  expect(rows()).toContain('Ship names')
})
