import { expect, it } from 'vitest'
import { applyChatStatus } from './chatPanelState'
import type { ChatMessage } from '../../../shared/ai'
import type { FileChange } from '../../../shared/changes'

const P = 'canon/mara.md'
const reply = (changes: FileChange[]): ChatMessage => ({
  role: 'assistant',
  content: 'Done.',
  at: '2026-01-01T00:00:01.000Z',
  changes
})

it('moves only the entries of the named review and keeps their id', () => {
  const old: FileChange = { relPath: P, kind: 'edit', status: 'pending', reviewId: 'r1' }
  const mine: FileChange = { relPath: P, kind: 'edit', status: 'pending', reviewId: 'r2' }
  const out = applyChatStatus([reply([old]), reply([mine])], P, 'r2', 'accepted')
  expect(out[0].changes).toEqual([old])
  expect(out[1].changes).toEqual([{ ...mine, status: 'accepted' }])
})

it('an entry saved before reviews had ids moves by path', () => {
  const legacy: FileChange = { relPath: P, kind: 'edit', status: 'accepted' }
  const out = applyChatStatus([reply([legacy])], P, 'r9', 'undone')
  expect(out[0].changes).toEqual([{ relPath: P, kind: 'edit', status: 'undone' }])
})

it('returns the same array when nothing matched', () => {
  const msgs = [reply([{ relPath: P, kind: 'edit', status: 'pending', reviewId: 'r1' }])]
  expect(applyChatStatus(msgs, P, 'r2', 'rejected')).toBe(msgs)
})
