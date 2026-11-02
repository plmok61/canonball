import {
  CLOUD_PROVIDERS,
  isProviderId,
  type AiStatus,
  type ChatMessage,
  type ChatThread,
  type ModelChoice
} from '../../../shared/ai'
import type { ChangeStatus, FileChange } from '../../../shared/changes'
import type { ReviewState } from '../../../shared/reviews'

/** A brand-new thread lives only in memory until its first message is saved. */
export interface View {
  thread: ChatThread | null
  saved: boolean
}

/** An empty thread that exists only in memory until its first save. */
export function newThread(title: string, now: string): ChatThread {
  return {
    version: 1,
    id: crypto.randomUUID(),
    title,
    createdAt: now,
    updatedAt: now,
    messages: []
  }
}

export function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

export function parseChoice(value: string): ModelChoice | null {
  const i = value.indexOf(':')
  if (i < 0) return null
  const provider = value.slice(0, i)
  const model = value.slice(i + 1)
  return isProviderId(provider) && model !== '' ? { provider, model } : null
}

export function hasConnection(s: AiStatus): boolean {
  return s.localUrl !== null || CLOUD_PROVIDERS.some((p) => s.keys[p])
}

/**
 * Main decided a change for this chat (and already wrote it to the thread file).
 * Mirrors main's rule: `undone` moves accepted entries, every other status moves pending ones.
 * Returns the same messages array when nothing matched.
 */
export function applyChatStatus(
  messages: ChatMessage[],
  relPath: string,
  status: ChangeStatus,
  error?: string
): ChatMessage[] {
  const from: ChangeStatus[] = status === 'undone' ? ['accepted', 'partly-accepted'] : ['pending']
  let touched = false
  const next = messages.map((m) => {
    if (!m.changes?.some((c) => c.relPath === relPath && from.includes(c.status))) return m
    touched = true
    return {
      ...m,
      changes: m.changes.map((c) => {
        if (c.relPath !== relPath || !from.includes(c.status)) return c
        const out: FileChange = { relPath: c.relPath, kind: c.kind, status }
        if (error !== undefined) out.error = error
        return out
      })
    }
  })
  return touched ? next : messages
}

/** True when any review still waits on this chat. */
export const hasWaitingFor = (reviewState: ReviewState, chatId: string): boolean =>
  reviewState.reviews.some((r) => (r.waitingByChat[chatId] ?? 0) > 0)

/** The DOM id of a chat tab in the tab bar. */
export const tabElementId = (tabId: string): string => `cb-chat-tab-${tabId}`
