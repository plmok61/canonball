# Chat Tabs and In-File Review Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Chats open as closable tabs with a history list, and AI changes are reviewed inside the file with red/green spots, per-spot and whole-file Accept/Reject, and a one-step Undo.

**Architecture:** A pure block-diff module (`src/shared/blocks.ts`) turns a file's base text and the AI's proposed text into "spots". Main replaces the one-proposal-per-edit store with a one-review-per-file store (`src/main/ai/reviews.ts`). The store builds every text it writes, writes only through `aiAccess`, and reports chat statuses that main saves into chat files. The renderer splits today's `ChatPanel` into a tab container and one `ChatTab` per open chat. The editor swaps to a read-only `ReviewPane` while its file has a review waiting.

**Tech Stack:** Electron, React 19, TypeScript, TipTap 3 (free packages, `@tiptap/pm` for decorations), Vitest, Testing Library.

**Spec:** `docs/superpowers/specs/2026-11-01-chat-tabs-and-review-design.md`

## Global Constraints

- AI text reaches disk only through `aiAccess.write` / `aiAccess.create` in main, and only after the writer presses Accept (or Undo restores the writer's own earlier text). The renderer never sends file text for a review action, only `relPath`, `version` and a spot id or `'all'`.
- Protected files never get reviews. `aiAccess.checkWrite` / `checkCreate` still refuse them.
- The renderer touches the disk only through `window.canonball`. Every new channel validates its arguments in main (`CHAT_ID_RE` for chat ids, `requireCurrentRoot` for roots).
- Opening, switching or closing tabs writes nothing into the project. Tab memory lives in `<userData>/settings.json`.
- No emoji or symbol characters as icons. ＋, ×, the clock, the trash can and the arrows are inline SVG in `src/renderer/src/icons.tsx` with `stroke="currentColor"`.
- Removed text: `background: var(--del-bg); text-decoration: line-through`. Added text: `background: var(--add-bg)`. Both tokens already exist in `src/renderer/src/theme/theme.css` for light and dark themes.
- Writers never see raw markdown in a review. Spots render through the editor's own TipTap extensions.
- Fixed copy:
  - Review bar: `AI suggested 1 change to this file` / `AI suggested N changes to this file`; for a new file `AI suggested this new file`. Buttons `Accept all`, `Reject all` (new file: `Accept`, `Reject`); arrows labelled `Previous change` / `Next change`; per-spot buttons `Accept` / `Reject` with aria-labels `Accept change N` / `Reject change N`.
  - Undo line: `Changes accepted` + button `Undo`.
  - Files changed box: `1 file changed` / `N files changed`, `M waiting`; row actions `Review`, `Undo`; statuses `Accepted`, `Rejected`, `Partly accepted`, `Undone`, `No longer available`, or the error text.
  - Close prompt: `This chat has changes waiting for review. Keep them waiting, or reject them?` with `Keep waiting`, `Reject them`, `Cancel`.
  - History delete confirm: `Delete this chat?`, or `Delete this chat? Its changes waiting for review will be rejected.`, with `Delete` and `Cancel`.
  - File action warning (native `confirmDialog`): message `This file has AI changes waiting. They'll be rejected.` (several files: `These files have AI changes waiting. They'll be rejected.`), ok `Continue`.
  - Stale review error: `These changes moved on. Look again.`
- Tests sit next to the code as `*.test.ts(x)`. Run one file with `npx vitest run <path>`. The whole suite is `npm test`; types are `npm run typecheck`.
- Work on a branch, not `main`. Every commit message ends with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **A scene break or short repeated paragraph** (`* * *`, `Yes.`) inside a spot when the file changes outside the app: rebase must not attach the spot to the wrong copy. Expected: the spot lands next to its own neighbours, or the review ends with `CHANGED_SINCE_PROPOSAL`. Test in Task 1 (`rebaseSpots` with repeated blocks).
2. **The writer types in the file while the AI is replying, then the change arrives.** Expected: the writer's words are kept and the AI's spots move onto them, or the review ends. Test in Task 3 (`get` after the disk moved on).
3. **Two tabs edit the same paragraph, then one tab is closed with Reject them.** Expected: that spot is rejected for both chats, and the other chat's other spots stay waiting. Test in Task 3 (`rejectChat` with shared owners).
4. **The renderer saves a thread with stale `pending` entries after main marked them decided.** Expected: the decided status in the file wins. Test in Task 5 (`saveChat` merge).
5. **Undo after the writer typed.** Expected: Undo is refused and disappears, and the writer's text is untouched. Test in Task 3 (`undo` when disk ≠ after) and Task 9 (undo line hides on typing).

---

## File Structure

**Shared**
- Create `src/shared/blocks.ts`: splitting markdown into blocks, block diff into spots, applying, rebasing and carrying owners. Pure.
- Create `src/shared/changes.ts`: `FileChange`, `ChangeStatus`, parsing, legacy proposal conversion, `changeNote`. Replaces `src/shared/proposals.ts` (deleted).
- Create `src/shared/reviews.ts`: `ReviewView`, `ReviewSummary`, `ReviewState`, `ReviewEvent`, `ChatTabs`, `STALE_REVIEW`.
- Modify `src/shared/ai.ts`: `ChatMessage.changes`, `ChatEvent` `change`, `ChatRequest.chatId`.
- Modify `src/shared/types.ts`: `AppSettings.chatTabs`, `CanonballApi` channels.

**Main**
- Create `src/main/ai/edits.ts`: `EditSpec`, `ProposalError`, `applyEdits` (moved from `proposals.ts`).
- Create `src/main/ai/reviews.ts`: `createReviewStore`. Replaces `src/main/ai/proposals.ts` (deleted).
- Modify `src/main/ai/tools.ts`, `src/main/ai/chatService.ts`: use the review store and its overlay access.
- Modify `src/main/chats.ts`: per-chat save queue, merge rule, `updateChangeStatus`, `deleteChat`.
- Modify `src/main/appSettings.ts`: `chatTabs`.
- Modify `src/main/ipc.ts`, `src/preload/index.ts`: new channels and events.

**Renderer**
- Create `src/renderer/src/review/useReviewState.ts`, `reviewDoc.ts`, `reviewPlugin.ts`, `ReviewPane.tsx`, `review.css`.
- Modify `src/renderer/src/editor/markdown.ts` (`markdownToNodes`), `Editor.tsx`.
- Modify `src/renderer/src/App.tsx`, `src/renderer/src/tree/FileTree.tsx`, `src/renderer/src/tree/useFileActions.ts`.
- Create `src/renderer/src/chat/ChatTab.tsx` (from `ChatPanel.tsx`), `FilesChanged.tsx`, `TabBar.tsx`, `ClosePrompt.tsx`, `History.tsx`.
- Rewrite `src/renderer/src/chat/ChatPanel.tsx` as the tab container. Modify `ChatHeader.tsx`. Delete `ProposalCard.tsx`, `useProposals.ts` and their tests.
- Modify `src/renderer/src/icons.tsx`.

---

### Task 1: Blocks and spots

**Files:**
- Create: `src/shared/blocks.ts`
- Test: `src/shared/blocks.test.ts`
- Modify: `src/shared/diff.ts` (export a generic `diffSeq`)

**Interfaces:**
- Produces:
  ```ts
  export interface RawSpot { baseStart: number; baseEnd: number; removed: string[]; added: string[] }
  export interface Spot extends RawSpot { id: string; owners: string[] }
  export function splitBlocks(md: string): string[]
  export function joinBlocks(blocks: string[]): string          // blocks.join('')
  export function findSpots(base: string[], proposed: string[]): RawSpot[]
  export function applySpots(base: string[], spots: RawSpot[], keep: (s: RawSpot, i: number) => boolean): string[]
  export function rebaseSpots(oldBase: string[], spots: RawSpot[], newBase: string[]): string[] | null
  export function carryOwners(old: Spot[], next: RawSpot[], chatId: string | null): Spot[]
  ```
  and in `diff.ts`: `export function diffSeq<T>(a: T[], b: T[], eq?: (x: T, y: T) => boolean): { kind: 'same' | 'add' | 'del'; item: T }[]`, with `diffLines` rewritten on top of it.

- [ ] **Step 1: Write the failing tests**

```ts
describe('splitBlocks', () => {
  it('round-trips exactly', () => {
    for (const md of ['', 'a', 'a\n\nb\n', '# H\ntext\n\n- one\n- two\n\n\n* * *\n', '---\ntitle: x\n\nnote: y\n---\nbody'])
      expect(joinBlocks(splitBlocks(md))).toBe(md)
  })
  it('splits paragraphs at blank lines, keeping the separator on the earlier block', () => {
    expect(splitBlocks('a\nb\n\nc\n')).toEqual(['a\nb\n\n', 'c\n'])
  })
  it('makes each list item and heading its own block', () => {
    expect(splitBlocks('- one\n- two\n# H\n1. x\n')).toEqual(['- one\n', '- two\n', '# H\n', '1. x\n'])
  })
  it('keeps leading front matter as one block even with blank lines inside', () => {
    expect(splitBlocks('---\na: 1\n\nb: 2\n---\nbody\n')).toEqual(['---\na: 1\n\nb: 2\n---\n', 'body\n'])
  })
})

describe('findSpots', () => {
  it('groups a run of changed blocks into one spot', () => {
    const base = splitBlocks('a\n\nb\n\nc\n\nd\n')
    const next = splitBlocks('a\n\nB\n\nC\n\nd\n')
    expect(findSpots(base, next)).toEqual([{ baseStart: 1, baseEnd: 3, removed: ['b\n\n', 'c\n\n'], added: ['B\n\n', 'C\n\n'] }])
  })
  it('reports a pure insertion with baseStart === baseEnd', () => {
    expect(findSpots(['a\n\n', 'c\n'], ['a\n\n', 'b\n\n', 'c\n'])).toEqual([{ baseStart: 1, baseEnd: 1, removed: [], added: ['b\n\n'] }])
  })
})

it('applySpots keeps only the chosen spots', () => {
  const base = splitBlocks('a\n\nb\n\nc\n')
  const spots = findSpots(base, splitBlocks('A\n\nb\n\nC\n'))
  expect(joinBlocks(applySpots(base, spots, (_s, i) => i === 1))).toBe('a\n\nb\n\nC\n')
})

describe('rebaseSpots', () => {
  const base = splitBlocks('* * *\n\nYes.\n\nShe left.\n\n* * *\n\nYes.\n')
  const spots = findSpots(base, splitBlocks('* * *\n\nYes.\n\nShe left at dawn.\n\n* * *\n\nYes.\n'))
  it('re-applies a spot by its neighbours when the writer added text elsewhere', () => {
    const moved = splitBlocks('Intro.\n\n* * *\n\nYes.\n\nShe left.\n\n* * *\n\nYes.\n')
    expect(joinBlocks(rebaseSpots(base, spots, moved)!)).toBe('Intro.\n\n* * *\n\nYes.\n\nShe left at dawn.\n\n* * *\n\nYes.\n')
  })
  it('returns null when the spot with its neighbours is no longer found exactly once', () => {
    const changed = splitBlocks('* * *\n\nYes.\n\nShe stayed.\n\n* * *\n\nYes.\n')
    expect(rebaseSpots(base, spots, changed)).toBeNull()
  })
  it('places a pure insertion between its neighbours', () => {
    const b = ['a\n\n', 'c\n']
    const s = findSpots(b, ['a\n\n', 'b\n\n', 'c\n'])
    expect(rebaseSpots(b, s, ['x\n\n', 'a\n\n', 'c\n'])).toEqual(['x\n\n', 'a\n\n', 'b\n\n', 'c\n'])
  })
})

describe('carryOwners', () => {
  it('keeps owners of unchanged spots and adds the chat to new or changed ones', () => {
    const old: Spot[] = [{ id: 's0', baseStart: 0, baseEnd: 1, removed: ['a\n\n'], added: ['A\n\n'], owners: ['c1'] }]
    const next: RawSpot[] = [old[0], { baseStart: 2, baseEnd: 3, removed: ['c\n'], added: ['C\n'] }]
    expect(carryOwners(old, next, 'c2').map((s) => [s.id, s.owners])).toEqual([['s0', ['c1']], ['s1', ['c2']]])
  })
  it('merges owners when a new edit grows an existing spot', () => {
    const old: Spot[] = [{ id: 's0', baseStart: 1, baseEnd: 2, removed: ['b\n\n'], added: ['B\n\n'], owners: ['c1'] }]
    const next: RawSpot[] = [{ baseStart: 1, baseEnd: 3, removed: ['b\n\n', 'c\n'], added: ['B\n\n', 'C\n'] }]
    expect(carryOwners(old, next, 'c2')[0].owners).toEqual(['c1', 'c2'])
  })
})
```

- [ ] **Step 2: Run them and see them fail**

Run: `npx vitest run src/shared/blocks.test.ts`
Expected: FAIL, module `./blocks` not found.

- [ ] **Step 3: Implement `src/shared/blocks.ts` and `diffSeq`**

`splitBlocks` walks lines, each line keeping its `\n`. A new block starts at a non-blank line when the current block already holds a non-blank line and either the previous line was blank or the line matches `/^\s*([-*+]|\d+[.)])\s|^#{1,6}\s/`. Blank lines join the block before them. Leading blank lines join the first block. A leading front matter (line 0 is exactly `---` and a later line is exactly `---`) is one block up to and including the closing fence's line. `findSpots` runs `diffSeq` on the blocks (exact string equality) and groups consecutive non-`same` runs. `rebaseSpots` builds, per spot, the needle `[base[baseStart-1]?, ...removed, base[baseEnd]?]`, anchored at index 0 when `baseStart === 0` and at the end when `baseEnd === base.length`. It must be found exactly once in `newBase`, and no two spots' matches may overlap. Then replace the `removed` part with `added`, from the last spot to the first. `carryOwners` matches each new spot to an unused old spot with equal `removed` and `added` (same owners). An unmatched spot gets the union of the owners of old spots whose `[baseStart, baseEnd]` overlaps it (closed ranges, so insertions at a boundary count), plus `chatId` when it isn't null. Ids are `s0, s1, …` in order.

- [ ] **Step 4: Run the tests, plus the existing diff tests**

Run: `npx vitest run src/shared/blocks.test.ts src/shared/diff.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/shared/blocks.ts src/shared/blocks.test.ts src/shared/diff.ts
git commit -m "feat: block diff and spots for in-file review"
```

---

### Task 2: Change entries and chat types

**Files:**
- Create: `src/shared/changes.ts`, `src/shared/changes.test.ts`, `src/shared/reviews.ts`
- Modify: `src/shared/ai.ts`, `src/shared/ai.test.ts`
- Delete: `src/shared/proposals.ts` (and its test, if any). Move `EXPIRED_PROPOSAL` and `CHANGED_SINCE_PROPOSAL` into `changes.ts` with the same text.

**Interfaces:**
- Produces in `changes.ts`:
  ```ts
  export type ChangeStatus = 'pending' | 'accepted' | 'rejected' | 'partly-accepted' | 'failed' | 'undone'
  export interface FileChange { relPath: string; kind: 'edit' | 'create'; status: ChangeStatus; error?: string }
  export const STATUS_LABEL: Record<ChangeStatus, string> // 'Waiting','Accepted','Rejected','Partly accepted','Failed','Undone'
  export const NO_LONGER_AVAILABLE = 'No longer available'
  export function parseFileChange(x: unknown): FileChange | null
  export function fromLegacyProposal(x: unknown): FileChange | null   // old { id, kind, relPath, before, after, status, error? }
  export function addChange(list: FileChange[], c: FileChange): FileChange[] // one entry per relPath; a later one replaces
  export function changeNote(c: FileChange): string
  export function displayPath(relPath: string): string                 // moved from proposals.ts
  ```
- Produces in `reviews.ts`:
  ```ts
  export interface ReviewView { relPath: string; kind: 'edit' | 'create'; version: number; base: string; spots: Spot[] }
  export interface ReviewSummary { relPath: string; kind: 'edit' | 'create'; version: number; waiting: number; waitingByChat: Record<string, number> }
  export interface ReviewState { reviews: ReviewSummary[]; undoable: string[] }
  export type ReviewEvent =
    | { kind: 'changed' }
    | { kind: 'fileWritten'; relPath: string }
    | { kind: 'chatStatus'; chatId: string; relPath: string; status: ChangeStatus; error?: string }
  export interface ChatTabs { open: string[]; active: string | null }
  export const STALE_REVIEW = 'These changes moved on. Look again.'
  ```
- Changes in `ai.ts`: `ChatMessage.proposals` → `changes?: FileChange[]`; `ChatEvent` `{ kind: 'proposal' }` → `{ requestId: string; kind: 'change'; change: FileChange }`; `ChatRequest` gains `chatId: string` (required, `CHAT_ID_RE`).

- [ ] **Step 1: Write the failing tests**

```ts
it('reads an old proposals array as change entries', () => {
  const t = parseChatThread({ ...thread, messages: [{ role: 'assistant', content: 'x', at: 't', proposals: [{ id: UUID, kind: 'edit', relPath: 'notes/a.md', before: 'a', after: 'b', status: 'failed', error: 'nope' }] }] })
  expect(t!.messages[0].changes).toEqual([{ relPath: 'notes/a.md', kind: 'edit', status: 'failed', error: 'nope' }])
  expect('proposals' in t!.messages[0]).toBe(false)
})
it('rejects an unknown change status', () => {
  expect(parseFileChange({ relPath: 'a.md', kind: 'edit', status: 'expired' })).toBeNull()
})
it('writes one note line per file for the model', () => {
  expect(changeNote({ relPath: 'canon/mara.md', kind: 'edit', status: 'partly-accepted' })).toBe('[Suggested changes to canon/mara.md: partly accepted]')
  expect(changeNote({ relPath: 'notes/x.md', kind: 'create', status: 'pending' })).toBe('[Suggested a new file notes/x.md: waiting]')
})
it('addChange keeps one entry per file', () => {
  const a = { relPath: 'a.md', kind: 'edit', status: 'pending' } as const
  expect(addChange([a], { ...a })).toHaveLength(1)
})
it('requires a chat id on a chat request', () => {
  expect(parseChatRequest({ requestId: 'r', model, messages })).toBeNull()
  expect(parseChatRequest({ requestId: 'r', chatId: UUID, model, messages })!.chatId).toBe(UUID)
})
```

Update the `turnsForModel` tests to expect `changeNote` lines in place of `proposalNote` lines.

- [ ] **Step 2: Run them and see them fail**

Run: `npx vitest run src/shared/changes.test.ts src/shared/ai.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `changes.ts` and `reviews.ts`, and update `ai.ts`**

`changeNote` uses lower-case `STATUS_LABEL` text. `parseChatThread` reads `changes` (through `parseFileChange`) and falls back to `proposals` (through `fromLegacyProposal`). Either one being malformed makes the thread unreadable, as today. Only `changes` is ever written.

- [ ] **Step 4: Run the tests**

Run: `npx vitest run src/shared`
Expected: PASS. (Main and renderer won't type-check until Tasks 3 to 11. Don't run `npm run typecheck` yet.)

- [ ] **Step 5: Commit**

```bash
git add src/shared
git commit -m "feat: change entries replace proposal cards in chat files"
```

---

### Task 3: The review store

**Files:**
- Create: `src/main/ai/edits.ts` (move `EditSpec`, `ProposalError`, `applyEdits` and their tests out of `proposals.ts`)
- Create: `src/main/ai/reviews.ts`, `src/main/ai/reviews.test.ts`
- Delete: `src/main/ai/proposals.ts`, `src/main/ai/proposals.test.ts`

**Interfaces:**
- Consumes: Task 1 (`splitBlocks`, `findSpots`, `applySpots`, `rebaseSpots`, `carryOwners`), Task 2 (`FileChange`, `ChangeStatus`, `ReviewView`, `ReviewState`, `STALE_REVIEW`, `CHANGED_SINCE_PROPOSAL`), `AiAccess`.
- Produces:
  ```ts
  export interface ReviewStoreEvents {
    changed(): void
    fileWritten(root: string, relPath: string): void
    chatStatus(root: string, chatId: string, relPath: string, status: ChangeStatus, error?: string): void
  }
  export interface ReviewStore {
    /** Same as `access`, except read() of a file under review returns the proposed text. */
    overlay(root: string, access: AiAccess): AiAccess
    proposeEdit(root: string, access: AiAccess, chatId: string, relPath: string, edits: EditSpec[]): Promise<FileChange>
    proposeCreate(root: string, access: AiAccess, chatId: string, relPath: string, content: string): Promise<FileChange>
    /** Syncs with disk first (rebase, or end the review as failed). */
    get(root: string, relPath: string): Promise<ReviewView | null>
    accept(root: string, relPath: string, version: number, spot: string | 'all'): Promise<void>
    reject(root: string, relPath: string, version: number, spot: string | 'all'): Promise<void>
    rejectChat(root: string, chatId: string): Promise<void>
    /** Rejects every review at or under these paths and forgets their Undo. */
    rejectFiles(root: string, relPaths: string[]): Promise<void>
    undo(root: string, relPath: string): Promise<void>
    state(root: string): ReviewState
    clear(): void
  }
  export function createReviewStore(deps: { access?: (root: string) => AiAccess; events: ReviewStoreEvents }): ReviewStore
  ```

Behaviour the tests pin:
- One review per `relPath`: `{ kind, base, proposed, version, spots, tally: Map<chatId, { accepted: number; rejected: number }> }`. `version` goes up on every change to the review.
- `proposeEdit` calls `access.checkWrite` and builds on `review.proposed` if there is a review, otherwise on the disk text. If the result equals the text it was built on, it throws `ProposalError("That edit doesn't change <path>")`. Spots are recomputed base → proposed, and owners go through `carryOwners(old, next, chatId)`. The edit pairs are not kept.
- `proposeCreate` calls `access.checkCreate`. A create review already waiting at that path throws `ProposalError("A new file at <path> is already waiting for review")`. A create review is one spot (`base: ''`), and later edits to it apply to its proposed text.
- Accepting a spot writes `applySpots(base, spots, only that spot)` through `aiAccess.write`; that text becomes the new base. Accept all writes `proposed`. A create review's Accept calls `aiAccess.create(relPath, proposed)`. Each Accept saves `lastAccept[relPath] = { before, after, owners }`, replacing any earlier one.
- Reject of a spot sets `proposed = applySpots(base, spots, every other spot)` and writes nothing.
- Before every accept, and in `get`, the store re-reads the file. When it differs from `base` (edit kind), `rebaseSpots` moves the spots. If that returns `null`, the review ends and every owner gets `chatStatus(..., 'failed', CHANGED_SINCE_PROPOSAL)`. A create review whose file now exists ends as failed with `A file with this name already exists.`
- A stale `version` throws `STALE_REVIEW` and changes nothing.
- When a chat has no waiting spots left in a review, it gets one `chatStatus`: `accepted` if its tally has no rejects, `rejected` if it has no accepts, and otherwise `partly-accepted`.
- `undo` writes `lastAccept.before` only if the disk equals `lastAccept.after`. Otherwise it throws `Undo isn't available: the file has changed since.` and drops `lastAccept`. A successful undo sends `chatStatus(..., 'undone')` to each owner whose status was already final. For owners with spots still waiting, it lowers their accepted tally and sends nothing. A review still waiting is then rebased onto the restored text.
- `state.undoable` lists the paths with a `lastAccept`. `rejectFiles` and `clear` drop them too.
- All mutations run one at a time on one queue, as `apply` does today. After each one, `events.changed()` fires, and `events.fileWritten` fires after each write.

- [ ] **Step 1: Write the failing tests** with a fake `AiAccess` over an in-memory `Map<string, string>` (the pattern in today's `proposals.test.ts`):

```ts
it('builds a second edit on the waiting text and merges both chats into one review', async () => {
  disk.set('notes/a.md', 'a\n\nb\n\nc\n')
  await store.proposeEdit(ROOT, access, C1, 'notes/a.md', [{ old_text: 'a', new_text: 'A' }])
  await store.proposeEdit(ROOT, access, C2, 'notes/a.md', [{ old_text: 'A', new_text: 'AA' }, { old_text: 'c', new_text: 'C' }])
  const v = (await store.get(ROOT, 'notes/a.md'))!
  expect(v.spots.map((s) => s.owners)).toEqual([[C1, C2], [C2]])
  expect(disk.get('notes/a.md')).toBe('a\n\nb\n\nc\n')
})
it('overlay read returns the proposed text', async () => { /* … */ expect((await store.overlay(ROOT, access).read('notes/a.md')).content).toBe('A\n\nb\n\nc\n') })
it('accepting one spot writes only that spot and keeps the rest waiting', async () => { /* expect disk 'A\n\nb\n\nc\n', state().reviews[0].waiting === 1 */ })
it('rejecting writes nothing', async () => { /* expect writes count 0 */ })
it('rejects a stale version', async () => { await expect(store.accept(ROOT, 'notes/a.md', 0, 's0')).rejects.toThrow(STALE_REVIEW) })
it('rebases onto text the writer typed meanwhile', async () => {
  // propose on 'a\n\nb\n'; disk becomes 'intro\n\na\n\nb\n'; get() shows the spot moved; accept writes 'intro\n\nA\n\nb\n'
})
it('ends the review as failed when the writer changed the spot itself', async () => {
  // expect chatStatus(ROOT, C1, 'notes/a.md', 'failed', CHANGED_SINCE_PROPOSAL); get() → null; nothing written
})
it('rejectChat rejects shared spots for both chats and leaves the other chat’s own spots', async () => {
  // C1 and C2 share s0; C2 owns s1. rejectChat(C1) → s0 rejected; s1 still waiting; C1 status 'rejected'; no status yet for C2
})
it('sends partly-accepted once a chat’s last spot is decided', async () => { /* accept s0, reject s1 → chatStatus 'partly-accepted' once */ })
it('undo restores the text from before the last accept', async () => { /* disk back to base; chatStatus 'undone' */ })
it('undo is refused after the file changed', async () => {
  // accept; disk.set(path, 'typed'); await expect(store.undo(...)).rejects.toThrow("Undo isn't available"); disk still 'typed'; state().undoable empty
})
it('never writes a protected file', async () => { /* checkWrite throws AccessDenied → proposeEdit rejects, no review */ })
it('a new file is created only on accept', async () => { /* proposeCreate; disk lacks path; accept 'all' → access.create called */ })
```

- [ ] **Step 2: Run them and see them fail**

Run: `npx vitest run src/main/ai/reviews.test.ts src/main/ai/edits.test.ts`
Expected: FAIL, `./reviews` not found (`edits.test.ts` passes once the move is done).

- [ ] **Step 3: Implement `createReviewStore`** to the behaviour list above.

- [ ] **Step 4: Run the tests**

Run: `npx vitest run src/main/ai/reviews.test.ts src/main/ai/edits.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/main/ai
git commit -m "feat: one review per file replaces the proposal store"
```

---

### Task 4: Tools and chat service use reviews

**Files:**
- Modify: `src/main/ai/tools.ts`, `src/main/ai/tools.test.ts`, `src/main/ai/chatService.ts`, `src/main/ai/chatService.test.ts`, `src/main/ai/fallback.ts` (import `EditSpec` from `./edits`)

**Interfaces:**
- Consumes: Task 3 `ReviewStore`; Task 2 `ChatRequest.chatId`, `ChatEvent` `change`.
- Produces: `createToolRunner(deps: { root: string; access: AiAccess; reviews: ReviewStore; chatId: string; onChange(c: FileChange): void })`; `createChatService({ resolve, fetch, reviews })` (the `proposals` dependency is removed).

- [ ] **Step 1: Write the failing tests**

```ts
it('propose_edit goes to the review store with the request’s chat id', async () => {
  await runner.run({ id: '1', name: 'propose_edit', args: { path: 'notes/a.md', edits: [{ old_text: 'a', new_text: 'A' }] } })
  expect(reviews.proposeEdit).toHaveBeenCalledWith(ROOT, access, CHAT, 'notes/a.md', [{ old_text: 'a', new_text: 'A' }])
  expect(onChange).toHaveBeenCalledWith({ relPath: 'notes/a.md', kind: 'edit', status: 'pending' })
})
it('the chat service reads files through the review overlay', async () => {
  // the fake store's overlay(root, access) returns an access whose read is spied; read_file uses it
})
it('emits a change event in place of a proposal event', async () => {
  // events include { requestId, kind: 'change', change: { relPath, kind: 'edit', status: 'pending' } }
})
```

- [ ] **Step 2: Run them and see them fail**

Run: `npx vitest run src/main/ai/tools.test.ts src/main/ai/chatService.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement.** In `chatService`, `const access = deps.reviews.overlay(root, accessFor(root))` is the one access used for memory, the session block, fallback packing and the tool runner.

- [ ] **Step 4: Run the main tests**

Run: `npx vitest run src/main/ai`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/main/ai
git commit -m "feat: AI tools propose into reviews and read waiting changes"
```

---

### Task 5: Chat files written by main

**Files:**
- Modify: `src/main/chats.ts`, `src/main/chats.test.ts`

**Interfaces:**
- Consumes: Task 2 `FileChange`, `ChangeStatus`.
- Produces:
  ```ts
  export function saveChat(root: string, thread: ChatThread): Promise<void>   // now queued per chat id
  export function updateChangeStatus(root: string, chatId: string, relPath: string, status: ChangeStatus, error?: string): Promise<void>
  export function deleteChat(root: string, id: string): Promise<void>
  ```

Rules:
- There is one promise chain per `root + id`, shared by `saveChat`, `updateChangeStatus` and `deleteChat`.
- **Merge rule in `saveChat`:** for each incoming message whose `at` and index match a message in the file, any change entry with the same `relPath` whose file status isn't `pending` keeps the file's `status` and `error`.
- `updateChangeStatus` sets `status` on every entry for `relPath` in that chat that is `pending`. For `undone`, it sets it on entries that are `accepted` or `partly-accepted`. A missing or unreadable chat file is left alone (no throw, no write).
- `deleteChat` validates the id with `CHAT_ID_RE`, resolves the path with `resolveInside`, and removes the file. A file that's already gone is fine.

- [ ] **Step 1: Write the failing tests**

```ts
it('keeps a decided status the renderer saved over with pending', async () => {
  await saveChat(root, withChange('pending'))
  await updateChangeStatus(root, ID, 'notes/a.md', 'accepted')
  await saveChat(root, withChange('pending'))
  expect((await loadChat(root, ID)).messages[1].changes![0].status).toBe('accepted')
})
it('undone replaces accepted but not rejected', async () => { /* … */ })
it('status updates and saves run in order for one chat', async () => {
  // fire saveChat and updateChangeStatus without awaiting between; final file has both the new message and the status
})
it('deleteChat removes the file and refuses a bad id', async () => {
  await deleteChat(root, ID); await expect(loadChat(root, ID)).rejects.toThrow('Chat not found')
  await expect(deleteChat(root, '../x')).rejects.toThrow('Invalid chat id')
})
```

- [ ] **Step 2: Run them and see them fail**

Run: `npx vitest run src/main/chats.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement.**

- [ ] **Step 4: Run the tests**

Run: `npx vitest run src/main/chats.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/main/chats.ts src/main/chats.test.ts
git commit -m "feat: main merges chat statuses and deletes chats"
```

---

### Task 6: Tab memory, IPC and preload

**Files:**
- Modify: `src/shared/types.ts`, `src/main/appSettings.ts`, `src/main/appSettings.test.ts`, `src/main/ipc.ts`, `src/preload/index.ts`

**Interfaces:**
- Consumes: Tasks 2, 3 and 5.
- Produces: `AppSettings.chatTabs: Record<string, ChatTabs>` (default `{}`), and on `CanonballApi` (removing `applyProposal` and `rejectProposal`):
  ```ts
  getReview(root: string, relPath: string): Promise<ReviewView | null>
  acceptChange(root: string, relPath: string, version: number, spot: string): Promise<void>   // spot id or 'all'
  rejectChange(root: string, relPath: string, version: number, spot: string): Promise<void>
  undoAccept(root: string, relPath: string): Promise<void>
  rejectChatChanges(root: string, chatId: string): Promise<void>
  rejectFileChanges(root: string, relPaths: string[]): Promise<void>
  getReviewState(root: string): Promise<ReviewState>
  onReviewEvent(handler: (e: ReviewEvent) => void): () => void
  deleteChat(root: string, id: string): Promise<void>
  getChatTabs(root: string): Promise<ChatTabs>
  setChatTabs(root: string, tabs: ChatTabs): Promise<void>
  ```

- [ ] **Step 1: Write the failing test**

```ts
it('reads chat tabs per project and drops bad ids', async () => {
  await writeFile(file, JSON.stringify({ chatTabs: { '/p': { open: [UUID, 'bad'], active: 'bad' } } }))
  expect((await loadSettings(file)).chatTabs).toEqual({ '/p': { open: [UUID], active: null } })
})
```

- [ ] **Step 2: Run it and see it fail**

Run: `npx vitest run src/main/appSettings.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement.**
  - `loadSettings` parses `chatTabs`.
  - In `ipc.ts`, create `const reviews = createReviewStore({ events })`. Its events send `canonball:reviewEvent` the same way `chatEvent` is sent, and `chatStatus` also calls `updateChangeStatus`.
  - Replace `proposals.clear()` with `reviews.clear()`.
  - Each new handler validates its arguments: `requireCurrentRoot`, string `relPath`, integer `version`, `spot` matching `/^s\d+$|^all$/`, and `CHAT_ID_RE`.
  - **Backstop:** after a successful rename, move, trash or protect, the handler calls `reviews.rejectFiles(root, <the source paths>)`.

- [ ] **Step 4: Run the tests and the main type check**

Run: `npx vitest run src/main && npm run typecheck:node`
Expected: PASS, with no type errors.

- [ ] **Step 5: Commit**

```bash
git add src/shared/types.ts src/main src/preload
git commit -m "feat: review and chat tab IPC channels"
```

---

### Task 7: Review state in the renderer, and the review document

**Files:**
- Create: `src/renderer/src/review/useReviewState.ts`, `useReviewState.test.ts`, `reviewDoc.ts`, `reviewDoc.test.ts`
- Modify: `src/renderer/src/editor/markdown.ts`, `markdown.test.ts`

**Interfaces:**
- Consumes: Task 6 API; Task 1 `splitBlocks`, `applySpots`.
- Produces:
  ```ts
  export function useReviewState(root: string): ReviewState            // refetches on every ReviewEvent
  export function markdownToNodes(editor: Editor, md: string): JSONContent[]   // markdown.ts; same preprocessing as loadIntoEditor
  export interface ReviewMark { node: number; kind: 'add' | 'del'; spotId: string; spotIndex: number; last: boolean }
  export function buildReviewDoc(view: ReviewView, toNodes: (md: string) => JSONContent[]): { doc: JSONContent; marks: ReviewMark[] }
  ```
  `buildReviewDoc` walks the base blocks and the spots in order. Unchanged runs become nodes with no mark. A spot contributes its `removed` nodes (`del`), then its `added` nodes (`add`). `last` is set on the spot's final node, which carries the buttons. A leading front-matter block is left out when unchanged. When it's changed, it shows as one paragraph, `Properties at the top of the file`.

- [ ] **Step 1: Write the failing tests**

```ts
it('marks removed then added nodes per spot', () => {
  const view = { relPath: 'a.md', kind: 'edit', version: 1, base: 'a\n\nb\n', spots: [{ id: 's0', baseStart: 1, baseEnd: 2, removed: ['b\n'], added: ['B\n'], owners: [] }] }
  const { doc, marks } = buildReviewDoc(view, (md) => [{ type: 'paragraph', content: [{ type: 'text', text: md.trim() }] }])
  expect(doc.content!.map((n) => n.content![0].text)).toEqual(['a', 'b', 'B'])
  expect(marks).toEqual([{ node: 1, kind: 'del', spotId: 's0', spotIndex: 0, last: false }, { node: 2, kind: 'add', spotId: 's0', spotIndex: 0, last: true }])
})
it('useReviewState refetches when a review event arrives', async () => { /* mock window.canonball; fire handler; expect second getReviewState call */ })
it('markdownToNodes turns a list item block into a list node', () => { /* expect [{ type: 'bulletList', … }] */ })
```

- [ ] **Step 2: Run them and see them fail**

Run: `npx vitest run src/renderer/src/review src/renderer/src/editor/markdown.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement.**

- [ ] **Step 4: Run the tests**

Run: same command.
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/renderer/src/review src/renderer/src/editor/markdown.ts src/renderer/src/editor/markdown.test.ts
git commit -m "feat: review state hook and review document builder"
```

---

### Task 8: The review pane

**Files:**
- Create: `src/renderer/src/review/reviewPlugin.ts`, `ReviewPane.tsx`, `ReviewPane.test.tsx`, `review.css`
- Modify: `src/renderer/src/icons.tsx` (add `ArrowUp`, `ArrowDown`, `Plus`, `Close`, `Clock`, `TrashCan`, in the same shape as `Gear`)

**Interfaces:**
- Consumes: Task 7 (`buildReviewDoc`, `markdownToNodes`); API `getReview`, `acceptChange`, `rejectChange`.
- Produces:
  ```ts
  export function reviewPlugin(marks: ReviewMark[], opts: { buttons: boolean; onDecide(spotId: string, accept: boolean): void }): Plugin
  export function ReviewPane(props: { root: string; relPath: string; version: number }): React.JSX.Element
  ```
  - The pane fetches `getReview(root, relPath)` whenever `version` changes.
  - It renders a read-only TipTap editor (`createExtensions()`, `editable: false`) whose content is `buildReviewDoc(view, (md) => markdownToNodes(editor, md))`.
  - The plugin adds `Decoration.node` with class `cb-review-del` or `cb-review-add` and `data-spot`. On each `last` node it adds a `Decoration.widget` holding two real `<button>`s (`Reject`, `Accept`, with aria-labels `Reject change N` / `Accept change N`).
  - Arrows scroll to the previous or next `[data-spot]` group and focus its Accept button.
  - On mount, the pane scrolls to the first spot.
  - Errors from IPC show in the bar with `role="alert"`. A `STALE_REVIEW` error refetches silently.
  - A create review shows no per-spot buttons, and the bar has `Reject` / `Accept`.

- [ ] **Step 1: Write the failing tests** (mock `window.canonball`):

```ts
it('shows the count and whole-file buttons', async () => {
  render(<ReviewPane root="/p" relPath="canon/mara.md" version={1} />)
  expect(await screen.findByText('AI suggested 2 changes to this file')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Accept all' })).toBeInTheDocument()
})
it('accepting one spot sends only its id and version', async () => {
  await user.click(await screen.findByRole('button', { name: 'Accept change 2' }))
  expect(api.acceptChange).toHaveBeenCalledWith('/p', 'canon/mara.md', 1, 's1')
})
it('marks removed and added text', async () => {
  expect(container.querySelectorAll('.cb-review-del')).toHaveLength(1)
  expect(container.querySelectorAll('.cb-review-add')).toHaveLength(2)
})
it('never shows markdown syntax', async () => { expect(container.textContent).not.toMatch(/\*\*|^#/m) })
it('a new file has one Accept and no per-spot buttons', async () => { /* kind 'create' */ })
```

- [ ] **Step 2: Run them and see them fail**

Run: `npx vitest run src/renderer/src/review/ReviewPane.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement.** `review.css` uses `var(--del-bg)` with `text-decoration: line-through` and `var(--add-bg)`. The bar uses `var(--accent-warn-bg)`, as in the mockup.

- [ ] **Step 4: Run the tests**

Run: same command.
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/renderer/src/review src/renderer/src/icons.tsx
git commit -m "feat: in-file review pane with per-spot accept and reject"
```

---

### Task 9: Editor, file tree and file actions

**Files:**
- Modify: `src/renderer/src/editor/Editor.tsx`, `Editor.test.tsx`, `src/renderer/src/App.tsx`, `App.test.tsx`, `src/renderer/src/tree/FileTree.tsx`, `FileTree.test.tsx`, `src/renderer/src/tree/useFileActions.ts`

**Interfaces:**
- Consumes: Task 7 `useReviewState`, Task 8 `ReviewPane`; API `undoAccept`, `rejectFileChanges`, `onReviewEvent`.
- Produces:
  - `Editor` props gain `review: ReviewSummary | null` and `undoable: boolean`.
  - `FileTree` gains `reviewPaths: ReadonlySet<string>`.
  - `useFileActions` options gain `reviewPaths: ReadonlySet<string>`.
  - `App` passes `reviewState` and `onOpenReview(relPath: string)` to `ChatPanel` (used in Task 11).

Behaviour:
- **Entering review.** When `review` becomes non-null, the editor flushes its autosave, sets itself non-editable, hides the `Toolbar`, and renders `<ReviewPane version={review.version}>` in place of `EditorContent`. If the flush fails, it shows the existing "not saved — retrying" status and still enters review (main's rebase keeps the writer's saved text safe).
- **Leaving review.** When `review` becomes null, the editor becomes editable again.
- **File writes.** `App` listens for `fileWritten` events: it refreshes the tree, and if the written file is the selected one, it bumps `reloadToken`. This replaces `onFileChanged`.
- **Undo line.** While `undoable` is true, the editor shows `Changes accepted · Undo` until the doc changes. The line clears on the first editor update after it appears. Clicking Undo calls `undoAccept`. An error shows in the line with `role="alert"`.
- **New-file reviews.** When the selected path has a `create` review, `App` renders `ReviewPane` directly in the editor panel, not `Editor`.
- **File tree marker.** Rows whose path is in `reviewPaths` show `<span className="cb-tree-review" aria-label="Changes waiting" />`.
- **File actions.** Before rename, move (including drag), trash and protect, `useFileActions` collects the review paths at or under each target. If any exist, it calls `confirmDialog` with the fixed copy, then `rejectFileChanges`, then the action. Cancel stops the action.

- [ ] **Step 1: Write the failing tests**

```ts
it('editor shows the review pane and cannot be typed in while a review waits', async () => {
  render(<Editor root="/p" relPath="canon/mara.md" isProtected={false} review={summary} undoable={false} />)
  expect(await screen.findByText(/AI suggested/)).toBeInTheDocument()
  expect(container.querySelector('[contenteditable="true"]')).toBeNull()
})
it('flushes unsaved typing before entering review', async () => { /* type, rerender with review, expect writeDoc called before getReview */ })
it('undo line disappears once the writer types', async () => { /* undoable true → line shown; type → line gone */ })
it('file tree marks files with changes waiting', () => { expect(screen.getByLabelText('Changes waiting')).toBeInTheDocument() })
it('trashing a file in review warns, rejects, then trashes', async () => {
  // confirmDialog resolves true → rejectFileChanges('/p', ['notes/a.md']) before trashEntries
})
it('cancelling the warning leaves the file and its review alone', async () => { /* confirmDialog false → neither called */ })
```

- [ ] **Step 2: Run them and see them fail**

Run: `npx vitest run src/renderer/src/editor src/renderer/src/tree src/renderer/src/App.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement.**

- [ ] **Step 4: Run the tests**

Run: same command.
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/renderer/src/editor src/renderer/src/tree src/renderer/src/App.tsx src/renderer/src/App.test.tsx
git commit -m "feat: editor enters review mode; tree marks and guards files in review"
```

---

### Task 10: One chat tab, and the files changed box

**Files:**
- Create: `src/renderer/src/chat/ChatTab.tsx`, `ChatTab.test.tsx` (port the per-thread cases from `ChatPanel.test.tsx`), `FilesChanged.tsx`, `FilesChanged.test.tsx`
- Delete: `src/renderer/src/chat/ProposalCard.tsx`, `ProposalCard.test.tsx`, `useProposals.ts`
- Modify: `src/renderer/src/chat/ChatLog.tsx` (its `renderProposals` prop becomes `renderChanges`), `chat.css` (remove `.cb-proposal*` and `.cb-diff*`)

**Interfaces:**
- Consumes: Task 2 types; Task 6 API; `flushAll`.
- Produces:
  ```ts
  export interface ChatTabHandle { stop(): void; hasWaiting(): boolean; chatId(): string | null }
  export interface ChatTabProps {
    root: string
    chatId: string | null            // null: a new chat, in memory until its first save
    active: boolean                  // inactive tabs stay mounted and are rendered with `hidden`
    chosen: ModelChoice | null
    connected: boolean
    startSession: boolean            // open the session form on mount
    reviewState: ReviewState
    onSaved(summary: ChatSummary): void
    onBusyChange(busy: boolean): void
    onOpenSettings(): void
    onOpenReview(relPath: string): void
  }
  export const ChatTab: React.ForwardRefExoticComponent<ChatTabProps & React.RefAttributes<ChatTabHandle>>
  export function FilesChanged(props: { changes: FileChange[]; chatId: string; reviewState: ReviewState; onReview(relPath: string): void; onUndo(relPath: string): void }): React.JSX.Element
  ```

`ChatTab` behaviour:
- It keeps today's `ChatPanel` per-thread logic: send, stream, stop, save chain, session hooks and error line. On mount, it loads `chatId` if it's set.
- Before `startChat`, it calls `await flushAll()`. On failure it shows `Couldn't save your own changes first: <message>` and doesn't send.
- The request includes `chatId: thread.id`.
- A `change` event runs `addChange` on the reply message.
- A `chatStatus` review event for its own chat id updates the matching entries in memory without saving (main already wrote them).
- `hasWaiting()` is true when any review's `waitingByChat[chatId] > 0`.

`FilesChanged` behaviour:
- The header shows the file count and, when there's any, `M waiting` from `waitingByChat`.
- A `pending` entry shows **Review** when a review is live for that path with this chat waiting. Otherwise it shows `No longer available`.
- `accepted` and `partly-accepted` entries show **Undo** when `undoable` includes the path.
- `failed` shows its error with `role="alert"`, or `Failed` when the error is empty.

- [ ] **Step 1: Write the failing tests**

```ts
it('flushes the writer’s typing before sending', async () => { /* expect flushAll before startChat */ })
it('sends the chat id with the request', async () => { expect(api.startChat).toHaveBeenCalledWith(expect.objectContaining({ chatId: expect.stringMatching(CHAT_ID_RE) })) })
it('keeps streaming while hidden', async () => { /* rerender active=false, emit delta, rerender active=true, text present */ })
it('files changed shows Review for a waiting file and opens it', async () => {
  await user.click(screen.getByRole('button', { name: 'Review' })); expect(onReview).toHaveBeenCalledWith('canon/mara.md')
})
it('a pending entry with no live review shows No longer available', () => { /* … */ })
it('shows Undo next to Accepted when the file is undoable', () => { /* … */ })
```

- [ ] **Step 2: Run them and see them fail**

Run: `npx vitest run src/renderer/src/chat/ChatTab.test.tsx src/renderer/src/chat/FilesChanged.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement.**

- [ ] **Step 4: Run the tests**

Run: same command.
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/renderer/src/chat
git commit -m "feat: chat tab component and files changed box"
```

---

### Task 11: The tab container and history

**Files:**
- Rewrite: `src/renderer/src/chat/ChatPanel.tsx`, `ChatPanel.test.tsx` (container cases)
- Create: `src/renderer/src/chat/TabBar.tsx`, `ClosePrompt.tsx`, `History.tsx`, `History.test.tsx`
- Modify: `src/renderer/src/chat/ChatHeader.tsx` (remove the chat `<select>` and add the History button), `chat.css`

**Interfaces:**
- Consumes: Task 10 `ChatTab` and `ChatTabHandle`; API `listChats`, `getChatTabs`, `setChatTabs`, `deleteChat`, `rejectChatChanges`.
- Produces: `ChatPanel(props: { root: string; aiVersion: number; reviewState: ReviewState; onOpenSettings(): void; onOpenReview(relPath: string): void })`.

Container behaviour:
- **Tab state.** Each tab is `{ tabId: string; chatId: string | null; title: string; busy: boolean; startSession: boolean }`, plus `activeTabId`. AI status and models are fetched here, once, and passed down.
- **Opening a project.** `getChatTabs(root)` gives the remembered tabs. The panel opens the ones still in `listChats`, in order, and activates `active` if it's still open. If there's nothing to open, it opens the newest chat, or one empty tab.
- **Remembering tabs.** Whenever the saved chat ids or the active tab change, it calls `setChatTabs(root, { open, active })`. Unsaved tabs aren't remembered.
- **`TabBar`.**
  - `role="tablist"`; each tab is `role="tab"` with `aria-selected`.
  - A close button per tab, aria-label `Close <title>`.
  - A busy dot per tab, aria-label `Replying`.
  - A `Plus` button, aria-label `New chat`.
  - `overflow-x: auto`.
- **Closing a tab.** If `hasWaiting()`, the panel shows `ClosePrompt`:
  - `Keep waiting` closes the tab.
  - `Reject them` calls `rejectChatChanges(root, chatId)`, then closes the tab.
  - `Cancel` does nothing.

  Closing calls `stop()` if the tab is busy. The tab to the right becomes active, or the one to the left. Closing the last tab leaves one empty tab.
- **Brainstorm** opens a new tab with `startSession: true`.
- **`History`.**
  - The clock button (aria-label `Chat history`, `aria-expanded`) opens a list of summaries, newest first.
  - A search box (aria-label `Search chats`) filters by title, case-insensitively.
  - Clicking a row opens the chat in a new tab, or switches to its tab if it's open.
  - Each row has a delete button, aria-label `Delete <title>`, with the inline confirm. The waiting variant of the copy is shown when any review has `waitingByChat[id] > 0`.
  - Confirming a delete stops and removes the chat's tab if it's open, calls `rejectChatChanges` if changes are waiting, calls `deleteChat`, and removes the summary.

- [ ] **Step 1: Write the failing tests**

```ts
it('opens remembered tabs and activates the remembered one', async () => { /* getChatTabs → {open:[A,B], active:B}; tabs A,B; B selected */ })
it('drops a remembered chat that no longer exists', async () => { /* … */ })
it('new chat opens a tab and switches to it', async () => { await user.click(screen.getByRole('button', { name: 'New chat' })); expect(screen.getAllByRole('tab')).toHaveLength(2) })
it('closing the last tab leaves one empty tab', async () => { /* … */ })
it('closing a tab with waiting changes asks first; Reject them rejects that chat', async () => {
  await user.click(screen.getByRole('button', { name: 'Close Mara’s family' }))
  await user.click(screen.getByRole('button', { name: 'Reject them' }))
  expect(api.rejectChatChanges).toHaveBeenCalledWith('/p', A)
})
it('closing a replying tab stops its reply', async () => { expect(api.cancelChat).toHaveBeenCalled() })
it('a reply keeps running in a background tab and shows a dot', async () => { expect(screen.getByLabelText('Replying')).toBeInTheDocument() })
it('saves open tabs to the app settings, never to the project', async () => { expect(api.setChatTabs).toHaveBeenCalledWith('/p', { open: [A, B], active: B }); expect(api.writeDoc).not.toHaveBeenCalled() })
it('history filters by title and opens a chat as a tab', async () => { /* … */ })
it('deleting from history asks, then removes the file and closes its tab', async () => { expect(api.deleteChat).toHaveBeenCalledWith('/p', A) })
it('Brainstorm opens the session form in a new tab', async () => { /* … */ })
```

- [ ] **Step 2: Run them and see them fail**

Run: `npx vitest run src/renderer/src/chat`
Expected: FAIL.

- [ ] **Step 3: Implement.**

- [ ] **Step 4: Run everything**

Run: `npm test && npm run typecheck && npm run lint`
Expected: all pass, with no type or lint errors.

- [ ] **Step 5: Commit**

```bash
git add src/renderer/src/chat
git commit -m "feat: chat tabs with history, close prompt and remembered tabs"
```

---

### Task 12: Check it in the app, and update the docs

**Files:**
- Modify: `OPEN_WORK.md`, `COMPLETED_WORK.md`, `docs/superpowers/specs/2026-11-01-chat-tabs-and-review-design.md` (Status: built), `docs/superpowers/specs/2026-10-31-canonball-app-design.md` (the "Right: AI chat" paragraph now describes tabs and in-file review)

- [ ] **Step 1: Run the app and walk the flow** with `npm run dev`, in a test project:
  1. Ask for an edit to a canon note that touches two paragraphs. Check the red and green spots, the review bar count, and that you can't type in the file.
  2. Accept one spot and reject the other. Check the file on disk and the chat row ("Partly accepted").
  3. Undo, then check the file is back. Accept again, type a word, and check the Undo line is gone.
  4. Open two tabs, start a reply in one, and switch to the other. Check the busy dot and that the reply finishes.
  5. Close a tab with changes waiting and choose Reject them.
  6. Quit and reopen. Check the tabs come back and an old waiting row says "No longer available".
  7. Delete a chat from History.

- [ ] **Step 2: Update `OPEN_WORK.md`.**
  - Remove the Phase 5 known gap "Switching chat threads during an Accept…" (it's fixed).
  - Replace the proposal-card notes with a short "Chat tabs and review" notes block: file locations, the one-review-per-file rule, the merge rule in `saveChat`, and that reviews and Undo don't survive quitting.
  - Add `COMPLETED_WORK.md` entries.

- [ ] **Step 3: Commit**

```bash
git add OPEN_WORK.md COMPLETED_WORK.md docs
git commit -m "docs: chat tabs and in-file review"
```
