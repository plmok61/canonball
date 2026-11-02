import { useRef } from 'react'
import { Close, Plus } from '../icons'
import { tabElementId } from './chatPanelState'

export interface TabBarTab {
  tabId: string
  title: string
  busy: boolean
}

interface Props {
  tabs: readonly TabBarTab[]
  activeTabId: string | null
  /** The id of the panel that shows a tab. */
  panelId(tabId: string): string
  onSelect(tabId: string): void
  onClose(tabId: string): void
  onNew(): void
}

/** One tab per open chat, each with its own close button, and ＋ for a new chat. */
export function TabBar({
  tabs,
  activeTabId,
  panelId,
  onSelect,
  onClose,
  onNew
}: Props): React.JSX.Element {
  const list = useRef<HTMLDivElement>(null)

  const focusTab = (tabId: string): void => {
    onSelect(tabId)
    list.current?.querySelector<HTMLElement>(`#${CSS.escape(tabElementId(tabId))}`)?.focus()
  }

  const onKeyDown = (e: React.KeyboardEvent, index: number): void => {
    let next: number | null = null
    if (e.key === 'ArrowRight') next = (index + 1) % tabs.length
    else if (e.key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length
    else if (e.key === 'Home') next = 0
    else if (e.key === 'End') next = tabs.length - 1
    if (next === null) return
    e.preventDefault()
    focusTab(tabs[next].tabId)
  }

  return (
    <div className="cb-tabbar">
      <div className="cb-tabs" role="tablist" aria-label="Open chats" ref={list}>
        {tabs.map((t, i) => {
          const selected = t.tabId === activeTabId
          return (
            <div
              key={t.tabId}
              role="presentation"
              className={selected ? 'cb-tab cb-tab-on' : 'cb-tab'}
            >
              <button
                type="button"
                role="tab"
                id={tabElementId(t.tabId)}
                className="cb-tab-title"
                aria-selected={selected}
                aria-controls={panelId(t.tabId)}
                tabIndex={selected ? 0 : -1}
                title={t.title}
                onClick={() => onSelect(t.tabId)}
                onKeyDown={(e) => onKeyDown(e, i)}
              >
                {t.title}
              </button>
              {t.busy && <span className="cb-tab-dot" role="img" aria-label="Replying" />}
              <button
                type="button"
                className="cb-tab-close"
                aria-label={`Close ${t.title}`}
                title="Close"
                onClick={() => onClose(t.tabId)}
              >
                <Close size={12} />
              </button>
            </div>
          )
        })}
      </div>
      <button
        type="button"
        className="cb-tab-new"
        aria-label="New chat"
        title="New chat"
        onClick={onNew}
      >
        <Plus size={14} />
      </button>
    </div>
  )
}
