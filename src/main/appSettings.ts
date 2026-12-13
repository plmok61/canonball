import { mkdir, readFile, writeFile } from 'fs/promises'
import { dirname } from 'path'
import type { AppSettings } from '../shared/types'
import { CHAT_ID_RE, normalizeLocalUrl, parseModelChoice } from '../shared/ai'
import type { ChatTabs } from '../shared/reviews'

const THEMES = ['light', 'dark', 'system']

function defaults(): AppSettings {
  return {
    lastProjectRoot: null,
    theme: 'system',
    ai: { localUrl: null, model: null },
    chatTabs: {}
  }
}

function parseChatTabs(x: unknown): Record<string, ChatTabs> {
  const out: Record<string, ChatTabs> = {}
  if (!x || typeof x !== 'object' || Array.isArray(x)) return out
  for (const [root, v] of Object.entries(x)) {
    if (!v || typeof v !== 'object') continue
    const t = v as { open?: unknown; active?: unknown }
    const open = Array.isArray(t.open)
      ? [
          ...new Set(
            t.open.filter((id): id is string => typeof id === 'string' && CHAT_ID_RE.test(id))
          )
        ]
      : []
    const active = typeof t.active === 'string' && open.includes(t.active) ? t.active : null
    out[root] = { open, active }
  }
  return out
}

function parseLocalUrl(x: unknown): string | null {
  if (typeof x !== 'string') return null
  try {
    return normalizeLocalUrl(x)
  } catch {
    return null
  }
}

export async function loadSettings(file: string): Promise<AppSettings> {
  try {
    const raw = JSON.parse(await readFile(file, 'utf8'))
    const base = defaults()
    const ai = raw.ai && typeof raw.ai === 'object' ? raw.ai : {}
    return {
      lastProjectRoot: typeof raw.lastProjectRoot === 'string' ? raw.lastProjectRoot : null,
      theme: THEMES.includes(raw.theme) ? raw.theme : base.theme,
      ai: { localUrl: parseLocalUrl(ai.localUrl), model: parseModelChoice(ai.model) },
      chatTabs: parseChatTabs(raw.chatTabs)
    }
  } catch {
    return defaults()
  }
}

export async function saveSettings(file: string, s: AppSettings): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, JSON.stringify(s, null, 2), 'utf8')
}

export interface SettingsStore {
  load(): Promise<AppSettings>
  update(fn: (s: AppSettings) => AppSettings): Promise<AppSettings>
}

export function createSettingsStore(file: string): SettingsStore {
  let chain: Promise<unknown> = Promise.resolve()
  return {
    load: () => loadSettings(file),
    update(fn) {
      const run = async (): Promise<AppSettings> => {
        const next = fn(await loadSettings(file))
        await saveSettings(file, next)
        return next
      }
      const result = chain.then(run, run)
      chain = result.catch(() => undefined)
      return result
    }
  }
}
