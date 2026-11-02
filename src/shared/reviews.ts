import type { Spot } from './blocks'
import type { ChangeStatus } from './changes'

export interface ReviewView {
  relPath: string
  kind: 'edit' | 'create'
  version: number
  base: string
  spots: Spot[]
}
export interface ReviewSummary {
  relPath: string
  kind: 'edit' | 'create'
  version: number
  waiting: number
  waitingByChat: Record<string, number>
}
export interface ReviewState {
  reviews: ReviewSummary[]
  undoable: string[]
}
export type ReviewEvent =
  | { kind: 'changed' }
  | { kind: 'fileWritten'; relPath: string }
  | { kind: 'chatStatus'; chatId: string; relPath: string; status: ChangeStatus; error?: string }
export interface ChatTabs {
  open: string[]
  active: string | null
}

export const STALE_REVIEW = 'These changes moved on. Look again.'
