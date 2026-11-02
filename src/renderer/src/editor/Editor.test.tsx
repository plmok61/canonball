// @vitest-environment jsdom
import { afterEach, beforeAll, expect, it, vi, type Mock } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { Editor as TipTapEditor } from '@tiptap/core'
import { Editor } from './Editor'
import { __resetSaveRegistryForTests } from './saveRegistry'

// jsdom lacks the layout APIs ProseMirror probes when scrolling/selecting.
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
})

afterEach(() => {
  vi.useRealTimers()
  cleanup()
  __resetSaveRegistryForTests()
  vi.restoreAllMocks()
})

function stub(
  content = 'Hello world\n',
  mtimeMs = 1
): Record<'readDoc' | 'writeDoc' | 'onFlushRequest' | 'lintGrammar', Mock> {
  const api = {
    lintGrammar: vi.fn(async (texts: string[]) => texts.map(() => [])),
    readDoc: vi.fn().mockResolvedValue({ content, mtimeMs }),
    writeDoc: vi.fn().mockResolvedValue({ content: '', mtimeMs: 2 }),
    onFlushRequest: vi.fn()
  }
  ;(window as unknown as { canonball: object }).canonball = api
  return api
}

async function ready(): Promise<TipTapEditor> {
  const dom = await waitFor(() => {
    const el = document.querySelector('.ProseMirror') as
      (HTMLElement & { editor?: TipTapEditor }) | null
    if (!el?.editor || el.getAttribute('contenteditable') !== 'true') throw new Error('not ready')
    return el
  })
  return (dom as HTMLElement & { editor: TipTapEditor }).editor
}

it('does not write when a file is opened and closed without edits', async () => {
  const api = stub()
  const { unmount } = render(<Editor root="/p" relPath="canon/a.md" isProtected={false} />)
  await ready()
  unmount()
  await Promise.resolve()
  expect(api.writeDoc).not.toHaveBeenCalled()
})

it('flushes pending save on file switch', async () => {
  const api = stub()
  const { rerender } = render(<Editor root="/p" relPath="canon/a.md" isProtected={false} />)
  const editor = await ready()
  act(() => {
    editor.commands.insertContent('typed ')
  })
  rerender(<Editor root="/p" relPath="canon/b.md" isProtected={false} />)
  await waitFor(() => expect(api.writeDoc).toHaveBeenCalledTimes(1))
  expect(api.writeDoc.mock.calls[0][0]).toBe('/p')
  expect(api.writeDoc.mock.calls[0][1]).toBe('canon/a.md')
  expect(api.writeDoc.mock.calls[0][2]).toContain('typed')
})

it('registers a flush handler that saves pending text', async () => {
  const api = stub()
  render(<Editor root="/p" relPath="canon/a.md" isProtected={false} />)
  const editor = await ready()
  act(() => {
    editor.commands.insertContent('typed ')
  })
  const handler = api.onFlushRequest.mock.calls.at(-1)![0] as () => Promise<void>
  await handler()
  expect(api.writeDoc).toHaveBeenCalledTimes(1)
})

it('shows the protected banner when the file is protected', async () => {
  stub()
  const { rerender } = render(<Editor root="/p" relPath="drafts/ch1.md" isProtected={true} />)
  await ready()
  expect(screen.getByText("Protected — AI won't edit")).toBeInTheDocument()
  rerender(<Editor root="/p" relPath="drafts/ch1.md" isProtected={false} />)
  await ready()
  expect(screen.queryByText("Protected — AI won't edit")).toBeNull()
})

it('shows path, word count excluding hints, and saved status', async () => {
  stub('<!-- hidden hint words here -->\n\nOne two three\n')
  render(<Editor root="/p" relPath="canon/a.md" isProtected={false} />)
  await ready()
  await waitFor(() => expect(screen.getByText('3 words')).toBeInTheDocument())
  expect(screen.getByText('canon/a.md')).toBeInTheDocument()
  expect(screen.getByText('saved')).toBeInTheDocument()
})

it('reloads from disk on focus when clean and mtime changed', async () => {
  const api = stub('old text\n', 1)
  render(<Editor root="/p" relPath="canon/a.md" isProtected={false} />)
  await ready()
  expect(document.querySelector('.ProseMirror')).toHaveTextContent('old text')
  api.readDoc.mockResolvedValue({ content: 'new text\n', mtimeMs: 5 })
  fireEvent.focus(window)
  await waitFor(() => expect(document.querySelector('.ProseMirror')).toHaveTextContent('new text'))
  expect(api.writeDoc).not.toHaveBeenCalled()
})

it('reloadToken reloads a clean editor from disk', async () => {
  const api = stub('old text\n', 1)
  const { rerender } = render(
    <Editor root="/p" relPath="canon/a.md" isProtected={false} reloadToken={0} />
  )
  await ready()
  expect(document.querySelector('.ProseMirror')).toHaveTextContent('old text')
  api.readDoc.mockResolvedValue({ content: 'new text\n', mtimeMs: 5 })
  rerender(<Editor root="/p" relPath="canon/a.md" isProtected={false} reloadToken={1} />)
  await waitFor(() => expect(document.querySelector('.ProseMirror')).toHaveTextContent('new text'))
  expect(api.writeDoc).not.toHaveBeenCalled()
})

it('reloadToken leaves a dirty editor alone', async () => {
  const api = stub('old text\n', 1)
  const { rerender } = render(
    <Editor root="/p" relPath="canon/a.md" isProtected={false} reloadToken={0} />
  )
  const editor = await ready()
  act(() => {
    editor.commands.insertContent('mine ')
  })
  api.readDoc.mockResolvedValue({ content: 'new text\n', mtimeMs: 5 })
  const callsBefore = api.readDoc.mock.calls.length
  rerender(<Editor root="/p" relPath="canon/a.md" isProtected={false} reloadToken={1} />)
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20))
  })
  expect(api.readDoc.mock.calls.length).toBe(callsBefore)
  expect(document.querySelector('.ProseMirror')).toHaveTextContent('mine')
  expect(document.querySelector('.ProseMirror')).not.toHaveTextContent('new text')
})

it('opening a file does not reload it again for an earlier reloadToken', async () => {
  const api = stub('old text\n', 1)
  render(<Editor root="/p" relPath="canon/a.md" isProtected={false} reloadToken={3} />)
  await ready()
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20))
  })
  expect(api.readDoc).toHaveBeenCalledTimes(1)
})

it('does not reload on focus when there are unsaved edits', async () => {
  const api = stub('old text\n', 1)
  render(<Editor root="/p" relPath="canon/a.md" isProtected={false} />)
  const editor = await ready()
  act(() => {
    editor.commands.insertContent('mine ')
  })
  api.readDoc.mockResolvedValue({ content: 'new text\n', mtimeMs: 5 })
  const callsBefore = api.readDoc.mock.calls.length
  fireEvent.focus(window)
  // give any (wrongly) triggered reload time to read and apply
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20))
  })
  expect(api.readDoc.mock.calls.length).toBe(callsBefore)
  expect(document.querySelector('.ProseMirror')).toHaveTextContent('mine')
  expect(document.querySelector('.ProseMirror')).not.toHaveTextContent('new text')
})

it('does not write when an edit is undone on a file whose round trip normalizes', async () => {
  const api = stub('_em_\n')
  render(<Editor root="/p" relPath="canon/a.md" isProtected={false} />)
  const editor = await ready()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const end = editor.state.doc.content.size - 1
  act(() => {
    editor.commands.insertContentAt(end, 'x')
  })
  act(() => {
    editor.commands.deleteRange({ from: end, to: end + 1 })
  })
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000)
  })
  expect(api.writeDoc).not.toHaveBeenCalled()
})

it('shows a message when the file cannot be read', async () => {
  const api = stub()
  api.readDoc.mockRejectedValue(new Error('boom'))
  render(<Editor root="/p" relPath="canon/a.md" isProtected={false} />)
  expect(await screen.findByText("Couldn't open this file: boom")).toBeInTheDocument()
})

it('shows not saved — retrying when a save fails', async () => {
  const api = stub()
  const editor = await (async () => {
    render(<Editor root="/p" relPath="canon/a.md" isProtected={false} />)
    return ready()
  })()
  api.writeDoc.mockRejectedValue(new Error('disk full'))
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  act(() => {
    editor.commands.insertContent('typed ')
  })
  await act(async () => {
    await vi.advanceTimersByTimeAsync(900)
  })
  expect(screen.getByText('not saved — retrying')).toBeInTheDocument()
  api.writeDoc.mockResolvedValue({ content: '', mtimeMs: 3 })
})

it('retries and succeeds after a failed save', async () => {
  const api = stub()
  render(<Editor root="/p" relPath="canon/a.md" isProtected={false} />)
  const editor = await ready()
  api.writeDoc.mockRejectedValueOnce(new Error('disk full'))
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  act(() => {
    editor.commands.insertContent('typed ')
  })
  await act(async () => {
    await vi.advanceTimersByTimeAsync(900)
  })
  expect(screen.getByText('not saved — retrying')).toBeInTheDocument()
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000)
  })
  expect(screen.getByText('saved')).toBeInTheDocument()
  expect(api.writeDoc).toHaveBeenCalledTimes(2)
})

it('failed save on file switch is retried and flushed on quit', async () => {
  const api = stub()
  const { rerender } = render(<Editor root="/p" relPath="canon/a.md" isProtected={false} />)
  const editor = await ready()
  api.writeDoc.mockRejectedValueOnce(new Error('disk full'))
  act(() => {
    editor.commands.insertContent('typed ')
  })
  rerender(<Editor root="/p" relPath="canon/b.md" isProtected={false} />)
  await waitFor(() => expect(api.writeDoc).toHaveBeenCalledTimes(1))
  await ready()
  const handler = api.onFlushRequest.mock.calls.at(-1)![0] as () => Promise<void>
  await handler()
  const writes = api.writeDoc.mock.calls.filter((c) => c[1] === 'canon/a.md')
  expect(writes.length).toBe(2)
  expect(writes[1][2]).toContain('typed')
})

it('rejects the flush request when an orphaned save still fails', async () => {
  const api = stub()
  const { rerender } = render(<Editor root="/p" relPath="canon/a.md" isProtected={false} />)
  const editor = await ready()
  api.writeDoc.mockRejectedValue(new Error('disk full'))
  act(() => {
    editor.commands.insertContent('typed ')
  })
  rerender(<Editor root="/p" relPath="canon/b.md" isProtected={false} />)
  await ready()
  const handler = api.onFlushRequest.mock.calls.at(-1)![0] as () => Promise<void>
  await expect(handler()).rejects.toThrow('disk full')
  api.writeDoc.mockResolvedValue({ content: '', mtimeMs: 3 })
})

function diskStub(): { disk: Map<string, string>; api: ReturnType<typeof stub> } {
  const api = stub()
  const disk = new Map<string, string>([
    ['canon/a.md', 'Alpha\n'],
    ['canon/b.md', 'Beta\n']
  ])
  api.readDoc.mockImplementation(async (p: string) => ({ content: disk.get(p) ?? '', mtimeMs: 1 }))
  api.writeDoc.mockImplementation(async (_root: string, p: string, c: string) => {
    disk.set(p, c)
    return { content: c, mtimeMs: 2 }
  })
  return { disk, api }
}

it('reopening a file with a pending orphan save never loses either version (orphan succeeds)', async () => {
  const { disk, api } = diskStub()
  const { rerender } = render(<Editor root="/p" relPath="canon/a.md" isProtected={false} />)
  const editor = await ready()
  api.writeDoc.mockRejectedValueOnce(new Error('slow disk'))
  act(() => {
    editor.commands.insertContent('typed ')
  })
  rerender(<Editor root="/p" relPath="canon/b.md" isProtected={false} />)
  await waitFor(() => expect(api.writeDoc).toHaveBeenCalledTimes(1))
  rerender(<Editor root="/p" relPath="canon/a.md" isProtected={false} />)
  await waitFor(() => expect(document.querySelector('.ProseMirror')).toHaveTextContent('typed'))
  expect(disk.get('canon/a.md')).toContain('typed')
  // a later edit in the new editor is the final word on disk
  const editor2 = await ready()
  act(() => {
    editor2.commands.insertContent('newer ')
  })
  const handler = api.onFlushRequest.mock.calls.at(-1)![0] as () => Promise<void>
  await handler()
  expect(disk.get('canon/a.md')).toContain('newer')
  expect(disk.get('canon/a.md')).toContain('typed')
})

it('reopening a file with a pending orphan save never loses either version (orphan still failing)', async () => {
  const { disk, api } = diskStub()
  const { rerender } = render(<Editor root="/p" relPath="canon/a.md" isProtected={false} />)
  const editor = await ready()
  const realWrite = api.writeDoc.getMockImplementation()!
  api.writeDoc.mockRejectedValue(new Error('disk full'))
  act(() => {
    editor.commands.insertContent('typed ')
  })
  rerender(<Editor root="/p" relPath="canon/b.md" isProtected={false} />)
  await waitFor(() => expect(api.writeDoc).toHaveBeenCalledTimes(1))
  rerender(<Editor root="/p" relPath="canon/a.md" isProtected={false} />)
  await waitFor(() => expect(document.querySelector('.ProseMirror')).toHaveTextContent('typed'))
  const editor2 = await ready()
  act(() => {
    editor2.commands.insertContent('newer ')
  })
  api.writeDoc.mockImplementation(realWrite)
  const handler = api.onFlushRequest.mock.calls.at(-1)![0] as () => Promise<void>
  await handler()
  expect(disk.get('canon/a.md')).toContain('typed')
  expect(disk.get('canon/a.md')).toContain('newer')
  // exactly one writer: no later write may bring back older text
  const writesAfter = api.writeDoc.mock.calls.length
  await new Promise((r) => setTimeout(r, 50))
  expect(api.writeDoc.mock.calls.length).toBe(writesAfter)
})

it('undo immediately after open neither changes the doc nor writes', async () => {
  const api = stub('# Chapter\n\nShe left.\n')
  render(<Editor root="/p" relPath="drafts/ch1.md" isProtected={false} />)
  const editor = await ready()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  act(() => {
    editor.commands.undo()
  })
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000)
  })
  expect(document.querySelector('.ProseMirror')).toHaveTextContent('She left.')
  expect(api.writeDoc).not.toHaveBeenCalled()
})

it('undo after focus reload does not restore pre-reload text', async () => {
  const api = stub('old text\n', 1)
  render(<Editor root="/p" relPath="canon/a.md" isProtected={false} />)
  const editor = await ready()
  // an edit that is saved, so the editor is clean before the reload
  act(() => {
    editor.commands.insertContent('mine ')
  })
  const handler = api.onFlushRequest.mock.calls.at(-1)![0] as () => Promise<void>
  await handler()
  expect(api.writeDoc).toHaveBeenCalledTimes(1)
  api.readDoc.mockResolvedValue({ content: 'external text\n', mtimeMs: 5 })
  fireEvent.focus(window)
  await waitFor(() =>
    expect(document.querySelector('.ProseMirror')).toHaveTextContent('external text')
  )
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  act(() => {
    editor.commands.undo()
  })
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000)
  })
  expect(document.querySelector('.ProseMirror')).toHaveTextContent('external text')
  expect(document.querySelector('.ProseMirror')).not.toHaveTextContent('mine')
  expect(api.writeDoc).toHaveBeenCalledTimes(1)
})

it('the page is spellchecked and never autocorrected', async () => {
  stub()
  render(<Editor root="/p" relPath="canon/a.md" isProtected={false} />)
  await ready()
  const pm = document.querySelector('.ProseMirror')
  expect(pm).toHaveAttribute('spellcheck', 'true')
  expect(pm).toHaveAttribute('autocorrect', 'off')
  expect(pm).toHaveAttribute('autocapitalize', 'off')
})

it('hints and raw nodes opt out of spellcheck', async () => {
  stub('<!-- hint -->\n\nText <span>x</span>\n')
  render(<Editor root="/p" relPath="canon/a.md" isProtected={false} />)
  await ready()
  const nodes = document.querySelectorAll('.cb-hint, .cb-raw')
  expect(nodes.length).toBeGreaterThan(0)
  nodes.forEach((n) => expect(n).toHaveAttribute('spellcheck', 'false'))
})

function flagTheThe(stubApi: ReturnType<typeof stub>): void {
  stubApi.lintGrammar.mockImplementation(async (texts: string[]) =>
    texts.map((t) => {
      const at = t.indexOf('the the')
      return at === -1
        ? []
        : [
            {
              start: at,
              end: at + 7,
              problem: 'the the',
              message: 'Repeated word.',
              kind: 'Repetition',
              suggestions: [{ label: 'the', replacement: 'the' }]
            }
          ]
    })
  )
}

async function underlined(): Promise<Element> {
  return waitFor(
    () => {
      const el = document.querySelector('.cb-grammar')
      if (!el) throw new Error('no underline yet')
      return el
    },
    { timeout: 3000 }
  )
}

it('linting never writes the file', async () => {
  const api = stub('She saw the the cat.\n')
  flagTheThe(api)
  render(<Editor root="/p" relPath="canon/a.md" isProtected={false} />)
  await ready()
  await underlined()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000)
  })
  expect(api.writeDoc).not.toHaveBeenCalled()
})

it('clicking an underline shows the message and fixes; choosing one fixes the text and saves', async () => {
  const api = stub('She saw the the cat.\n')
  flagTheThe(api)
  render(<Editor root="/p" relPath="canon/a.md" isProtected={false} />)
  const editor = await ready()
  fireEvent.click(await underlined())
  const dialog = await screen.findByRole('dialog', { name: 'Grammar suggestion' })
  expect(dialog).toHaveTextContent('Repeated word.')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  fireEvent.click(screen.getByRole('button', { name: 'the' }))
  expect(editor.state.doc.textContent).toBe('She saw the cat.')
  expect(screen.queryByRole('dialog')).toBeNull()
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000)
  })
  expect(api.writeDoc).toHaveBeenCalledTimes(1)
  expect(api.writeDoc.mock.calls[0][2]).toContain('She saw the cat.')
})

it('right-clicking an underline opens the popover and suppresses the native menu', async () => {
  const api = stub('She saw the the cat.\n')
  flagTheThe(api)
  render(<Editor root="/p" relPath="canon/a.md" isProtected={false} />)
  await ready()
  const el = await underlined()
  const notCancelled = fireEvent.contextMenu(el)
  expect(notCancelled).toBe(false)
  expect(await screen.findByRole('dialog', { name: 'Grammar suggestion' })).toBeInTheDocument()
})

it('right-click on an underline with no fixes leaves the native menu alone', async () => {
  const api = stub('She saw the the cat.\n')
  api.lintGrammar.mockImplementation(async (texts: string[]) =>
    texts.map((t) => {
      const at = t.indexOf('the the')
      return at === -1
        ? []
        : [
            {
              start: at,
              end: at + 7,
              problem: 'the the',
              message: 'Repeated word.',
              kind: 'Repetition',
              suggestions: []
            }
          ]
    })
  )
  render(<Editor root="/p" relPath="canon/a.md" isProtected={false} />)
  await ready()
  const el = await underlined()
  const notCancelled = fireEvent.contextMenu(el)
  expect(notCancelled).toBe(true)
  await new Promise((r) => setTimeout(r, 10))
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('Escape closes the popover without changing the text', async () => {
  const api = stub('She saw the the cat.\n')
  flagTheThe(api)
  render(<Editor root="/p" relPath="canon/a.md" isProtected={false} />)
  const editor = await ready()
  fireEvent.click(await underlined())
  await screen.findByRole('dialog')
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(editor.state.doc.textContent).toBe('She saw the the cat.')
})

it('Ignore removes the underline', async () => {
  const api = stub('She saw the the cat.\n')
  flagTheThe(api)
  render(<Editor root="/p" relPath="canon/a.md" isProtected={false} />)
  const editor = await ready()
  fireEvent.click(await underlined())
  fireEvent.click(await screen.findByRole('button', { name: 'Ignore' }))
  expect(document.querySelector('.cb-grammar')).toBeNull()
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(editor.state.doc.textContent).toBe('She saw the the cat.')
})

// ---- Review mode and the undo line ----

const SUMMARY = {
  relPath: 'canon/mara.md',
  kind: 'edit' as const,
  version: 1,
  waiting: 1,
  waitingByChat: {}
}
const VIEW = {
  relPath: 'canon/mara.md',
  kind: 'edit' as const,
  version: 1,
  base: 'Hello world\n',
  spots: [
    {
      id: 's0',
      baseStart: 0,
      baseEnd: 1,
      removed: ['Hello world\n'],
      added: ['Hello there\n'],
      owners: []
    }
  ]
}

function reviewStub(
  content = 'Hello world\n'
): ReturnType<typeof stub> & Record<'getReview' | 'undoAccept', Mock> {
  const api = stub(content) as ReturnType<typeof stub> & Record<'getReview' | 'undoAccept', Mock>
  Object.assign(api, {
    getReview: vi.fn().mockResolvedValue(VIEW),
    acceptChange: vi.fn().mockResolvedValue(undefined),
    rejectChange: vi.fn().mockResolvedValue(undefined),
    undoAccept: vi.fn().mockResolvedValue(undefined)
  })
  Element.prototype.scrollIntoView = vi.fn()
  return api
}

const mainPage = (): HTMLElement =>
  document.querySelector('.cb-page .ProseMirror, .cb-page.ProseMirror') as HTMLElement

it('editor shows the review pane and cannot be typed in while a review waits', async () => {
  reviewStub()
  const { container } = render(
    <Editor
      root="/p"
      relPath="canon/mara.md"
      isProtected={false}
      review={SUMMARY}
      undoable={false}
    />
  )
  expect(await screen.findByText(/AI suggested/)).toBeInTheDocument()
  await act(async () => {})
  expect(container.querySelector('[contenteditable="true"]')).toBeNull()
  expect(screen.queryByRole('toolbar')).toBeNull()
  expect(screen.getByText('AI suggested 1 change to this file')).toBeInTheDocument()
})

it('flushes unsaved typing before entering review', async () => {
  const api = reviewStub()
  const { rerender, container } = render(
    <Editor root="/p" relPath="canon/mara.md" isProtected={false} review={null} undoable={false} />
  )
  const editor = await ready()
  act(() => {
    editor.commands.insertContent('typed ')
  })
  rerender(
    <Editor
      root="/p"
      relPath="canon/mara.md"
      isProtected={false}
      review={SUMMARY}
      undoable={false}
    />
  )
  // Not typeable from the moment the review arrives, even while the flush runs.
  expect(container.querySelector('[contenteditable="true"]')).toBeNull()
  expect(await screen.findByText('AI suggested 1 change to this file')).toBeInTheDocument()
  expect(api.writeDoc).toHaveBeenCalledTimes(1)
  expect(api.writeDoc.mock.calls[0][2]).toContain('typed')
  expect(api.writeDoc.mock.invocationCallOrder[0]).toBeLessThan(
    api.getReview.mock.invocationCallOrder[0]
  )
})

it('a failed flush still enters review and says the text is not saved', async () => {
  const api = reviewStub()
  const { rerender } = render(
    <Editor root="/p" relPath="canon/mara.md" isProtected={false} review={null} undoable={false} />
  )
  const editor = await ready()
  api.writeDoc.mockRejectedValue(new Error('disk full'))
  act(() => {
    editor.commands.insertContent('typed ')
  })
  rerender(
    <Editor
      root="/p"
      relPath="canon/mara.md"
      isProtected={false}
      review={SUMMARY}
      undoable={false}
    />
  )
  expect(await screen.findByText('AI suggested 1 change to this file')).toBeInTheDocument()
  expect(screen.getByText('not saved — retrying')).toBeInTheDocument()
  api.writeDoc.mockResolvedValue({ content: '', mtimeMs: 3 })
})

it('nothing autosaves while a review is shown', async () => {
  const api = reviewStub()
  render(
    <Editor
      root="/p"
      relPath="canon/mara.md"
      isProtected={false}
      review={SUMMARY}
      undoable={false}
    />
  )
  await screen.findByText('AI suggested 1 change to this file')
  await act(async () => {})
  const el = mainPage() as HTMLElement & { editor?: TipTapEditor }
  // Even a programmatic change to the hidden editor is not saved.
  act(() => {
    el.editor?.commands.insertContent('sneaky ')
  })
  await act(async () => {
    await new Promise((r) => setTimeout(r, 900))
  })
  expect(api.writeDoc).not.toHaveBeenCalled()
})

it('leaving review makes the editor editable again', async () => {
  reviewStub()
  const { rerender } = render(
    <Editor
      root="/p"
      relPath="canon/mara.md"
      isProtected={false}
      review={SUMMARY}
      undoable={false}
    />
  )
  await screen.findByText('AI suggested 1 change to this file')
  rerender(
    <Editor root="/p" relPath="canon/mara.md" isProtected={false} review={null} undoable={false} />
  )
  const editor = await ready()
  expect(editor.isEditable).toBe(true)
  expect(mainPage()).toHaveAttribute('contenteditable', 'true')
  expect(screen.queryByText(/AI suggested/)).toBeNull()
  expect(screen.getByRole('toolbar')).toBeInTheDocument()
})

it('leaving review stays read-only until the file is reloaded from disk', async () => {
  const api = reviewStub()
  const { rerender, container } = render(
    <Editor
      root="/p"
      relPath="canon/mara.md"
      isProtected={false}
      review={SUMMARY}
      undoable={false}
    />
  )
  await screen.findByText('AI suggested 1 change to this file')
  await waitFor(() => expect(api.readDoc).toHaveBeenCalledTimes(1))
  await act(async () => {})
  let resolve: (v: { content: string; mtimeMs: number }) => void = () => {}
  api.readDoc.mockReturnValueOnce(new Promise((r) => (resolve = r)))
  rerender(
    <Editor root="/p" relPath="canon/mara.md" isProtected={false} review={null} undoable={false} />
  )
  await act(async () => {})
  expect(api.readDoc).toHaveBeenCalledTimes(2)
  expect(container.querySelector('[contenteditable="true"]')).toBeNull()
  await act(async () => resolve({ content: 'Hello there\n', mtimeMs: 5 }))
  const editor = await ready()
  expect(editor.state.doc.textContent).toBe('Hello there')
  expect(api.writeDoc).not.toHaveBeenCalled()
})

it('undo line disappears once the writer types', async () => {
  reviewStub()
  const { rerender } = render(
    <Editor root="/p" relPath="canon/mara.md" isProtected={false} review={null} undoable={false} />
  )
  const editor = await ready()
  expect(screen.queryByText('Changes accepted')).toBeNull()
  rerender(<Editor root="/p" relPath="canon/mara.md" isProtected={false} review={null} undoable />)
  expect(screen.getByText('Changes accepted')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument()
  act(() => {
    editor.commands.insertContent('typed ')
  })
  expect(screen.queryByText('Changes accepted')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
})

it('clicking Undo calls undoAccept and shows an error in the line', async () => {
  const api = reviewStub()
  api.undoAccept.mockRejectedValue(new Error('The file changed since.'))
  render(<Editor root="/p" relPath="canon/mara.md" isProtected={false} review={null} undoable />)
  await ready()
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
  await waitFor(() => expect(api.undoAccept).toHaveBeenCalledWith('/p', 'canon/mara.md'))
  expect(await screen.findByRole('alert')).toHaveTextContent('The file changed since.')
})

it('a review that ended shows its reason above the text until dismissed', async () => {
  reviewStub()
  const onDismiss = vi.fn()
  const { container } = render(
    <Editor
      root="/p"
      relPath="canon/mara.md"
      isProtected={false}
      review={null}
      reviewEnded="This file changed after the AI suggested the edit."
      onReviewEndedDismiss={onDismiss}
    />
  )
  await ready()
  const notice = screen.getByRole('alert')
  expect(notice).toHaveClass('cb-review-ended')
  expect(notice).toHaveTextContent('This file changed after the AI suggested the edit.')
  // Above the text.
  const page = container.querySelector('.cb-page-scroll')!
  expect(notice.compareDocumentPosition(page) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
  expect(onDismiss).toHaveBeenCalledTimes(1)
})

it('typing dismisses the ended-review notice', async () => {
  reviewStub()
  const onDismiss = vi.fn()
  render(
    <Editor
      root="/p"
      relPath="canon/mara.md"
      isProtected={false}
      review={null}
      reviewEnded="Gone."
      onReviewEndedDismiss={onDismiss}
    />
  )
  const editor = await ready()
  expect(onDismiss).not.toHaveBeenCalled()
  act(() => {
    editor.commands.insertContent('typed ')
  })
  expect(onDismiss).toHaveBeenCalled()
})
