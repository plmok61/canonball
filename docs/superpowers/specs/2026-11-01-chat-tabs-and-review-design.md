# Chat tabs and in-file review

Date: 2026-11-01. Status: built.

## Why

The chat panel works, but it's awkward in two ways.

1. **One chat at a time.** Chats are picked from a dropdown in the header. You can't keep two conversations open side by side, and you can't start another chat while a reply is running.
2. **Reviewing AI edits happens in the wrong place.** Each suggested edit shows up as a diff card inside the chat, away from the file it changes. The diff is shown line by line in raw markdown, and the whole edit has to be accepted or rejected at once.

The writer wants the chat to work the way Cursor's does: several chat tabs that can be closed, and AI changes reviewed inside the file before they're saved.

## Goals

- Chats open as **tabs** across the top of the chat panel. Tabs can be opened, switched and closed.
- Closed chats stay saved and can be reopened from a **history list**.
- AI changes are **reviewed inside the file** they change: removed text has a reddish background, added text a greenish one, like a git diff.
- Every changed spot has its own **Accept** and **Reject** buttons, and the whole file has **Accept all** and **Reject all**.

## Non-goals

- Attachments and voice input.
- Git version control. That's a separate project, listed under Later in `OPEN_WORK.md`.
- Word-by-word diffs. A changed spot is a paragraph or a run of paragraphs (see "Spots" below).
- Keeping waiting reviews, or Undo, after the app quits (see "Quitting" below).
- Multi-step undo of accepts. Only the most recent Accept on a file can be undone.
- Any new AI writing ability. The hard rules stay the same: no continue-writing, rewrite-selection or ghost text, and no AI edits to protected files.

## Anti-goals

- **Saving text the writer didn't accept.** Rejected spots and undecided spots must never reach the disk.
- **Losing the writer's own typing.** Unsaved changes are flushed before a file enters review, as `useProposals` does today (`flushAll`).
- **Showing raw markdown.** The review shows formatted text, just like the editor. Writers never see `**`, `#` or `-`.
- **Letting the AI edit a protected file** through the new review path. Every write still goes through `aiAccess` in main.

## The chat panel

The approved mockup is in `.superpowers/brainstorm/17896-1793583309/content/review-layout.html`. That folder is gitignored, so the details are repeated here.

**Header, top to bottom:**

1. **Tab bar.** One tab per open chat, plus a **＋** button at the end. Each tab shows the chat's title (`chatTitle` of the first message, or "New chat" before the first message) with an **×** to close it. A long title is cut off with an ellipsis. When the tabs don't fit, the tab bar scrolls sideways *(Claude's call)*.
2. **Controls row:** model picker, **Brainstorm**, **History** (a clock icon) and the settings gear. The chat dropdown is removed.

The model choice stays app-wide, as it is now.

### Tabs

- **＋** opens a new empty tab and switches to it. Like today, the new chat exists only in memory until its first message is saved.
- Clicking a tab switches to it. Each tab keeps its own conversation, composer text, error line, scroll position and brainstorm state.
- **Running replies.** A reply keeps streaming when you switch away from its tab. While a reply is running, its tab shows a small dot. You can start replies in other tabs at the same time. Main already tracks active requests by id (`chatService.ts`), so several can run together.
- **Closing a tab** with **×** takes the chat off the tab bar. Its file stays in `.canonball/chats/`. If the tab's reply is running, closing it stops the reply, the same as **Stop**.
- **Closing a tab that has changes waiting for review** first asks, inside the panel (not a native dialog): "This chat has changes waiting for review. Keep them waiting, or reject them?" The choices are **Keep waiting**, **Reject them** and **Cancel**.
- **Closing the last tab** leaves one empty "New chat" tab, so the panel always has a tab *(Claude's call)*.
- **Brainstorm** opens a new tab and shows the session start form there. Sessions otherwise work as they do today (`useSession.ts`, `SessionBanner`, `SessionStart`).

### Remembering tabs

The app remembers which tabs were open in each project, and which one was active, and reopens them the next time the project opens. This list is stored in the app's own settings under `userData`, keyed by project root, and not in the project folder, so opening and closing tabs never writes into the writer's project *(Claude's call)*. A remembered tab whose chat file is gone or unreadable is dropped without notice. With nothing remembered, the panel opens the newest chat as it does today, or an empty tab if there are no chats.

### History

- The clock button opens a list of every chat in the project, newest first, with a search box that filters by title *(Claude's call)*.
- Clicking a chat opens it as a new tab, or switches to its tab if it's already open.
- Each row has a delete button. Deleting asks for confirmation inside the list and then removes the chat file from `.canonball/chats/`. Deleting a chat that's open in a tab closes the tab. If that chat has changes waiting, the confirmation says so, and deleting rejects them.
- Deleting needs a new `deleteChat` IPC channel. Main resolves the path with `resolveInside` and accepts only ids that match `CHAT_ID_RE`.

## Reviewing AI changes

### In the chat

When a reply suggests changes, the reply shows a short **files changed** box instead of diff cards. The box shows the number of files and how many changes are still waiting, with one row per file: the file's name (`displayPath`) and a **Review** link. When a file has been decided, its row shows a status instead: "Accepted", "Rejected", "Partly accepted", "Undone" or the error.

Clicking **Review** opens the file in the editor, in review mode, and scrolls to its first waiting change.

`ProposalCard` is removed. Old chat files that hold proposal cards still load. A saved proposal still marked `pending` (left over from an earlier app run) shows as "No longer available", the same as today's `EXPIRED_PROPOSAL`.

### In the file

A file with changes waiting shows, in the editor:

- **A review bar** across the top of the file: "AI suggested N changes to this file", then up and down arrows to jump between changes, **Reject all** and **Accept all**.
- **The text, formatted as in the editor**, with every changed spot marked. Removed text has a reddish background and a strikethrough. Added text has a greenish background. Colours come from the theme tokens so they work in light and dark themes.
- **Small Reject and Accept buttons** at the end of each changed spot.
- **Read-only** until every spot is decided. The writer can't type in the file during review.

When the last spot is decided, the review bar goes away, the editor reloads the file from disk, and it becomes editable again.

**Files in review elsewhere.** If the file isn't the one open in the editor, the file tree shows a small marker on its row so the writer can find it *(Claude's call)*. If the open file gets changes, it enters review mode straight away. The writer's unsaved typing is flushed first.

**New files.** A suggested new file has no file on disk yet. Clicking Review shows its whole text in green, with one Accept and one Reject in the review bar and no per-spot buttons. Accept creates the file through `aiAccess.create`, and Reject drops it. Until then the file doesn't appear in the tree.

**Protected files** never get suggestions. Main refuses them already (`aiAccess.checkWrite` / `checkCreate`), and that doesn't change.

### Spots

A spot is one run of changed blocks *(Claude's call)*. A block is a paragraph, a heading, or a single list item or quote paragraph, so changing one item in a list marks only that item, not the whole list. Spots are found by diffing the two texts block by block. They aren't split into single words.

### Saving

- **Each Accept saves at once** *(Claude's call)*. Accepting a spot writes the file with that spot applied. Undecided spots stay waiting on top of the new text. Accept all saves every waiting spot in one write.
- **Reject** drops a spot without writing anything. Reject all drops every waiting spot.
- **Main builds the text it writes.** The renderer sends only which spot was accepted (by id), never the file text. Main rebuilds the new text from the review it holds and writes it through `aiAccess.write`. The Phase 5 rule still holds: AI text reaches the disk only through `aiAccess` and only after an Accept.
- **Undo.** The writer can undo an Accept. Undo puts the file back to the text it had just before that Accept. The undone change does **not** come back for review: no red and green, no Accept or Reject. It's gone, and the writer can ask the AI again.
  - *(Claude's call)* Undo appears as an **Undo** link next to "Accepted" or "Partly accepted" in the chat's files changed row. While the file is open, a small "Changes accepted · Undo" line also shows under the review bar's place at the top of the file, and it goes away when the writer starts typing.
  - *(Claude's call)* Only the most recent Accept on a file can be undone (one step). Main keeps the text from before that Accept and writes it back through `aiAccess.write`, but only if the file still holds exactly the text that Accept wrote. If the file has changed since, by the writer's typing or anything else, Undo is refused with "Undo isn't available: the file has changed since." The chat's Undo link shows only on rows from the review that last Accept came from. Undo is also gone after the app quits or the project switches.
  - *(Claude's call)* Undoing an Accept while other spots in the file are still waiting keeps those spots waiting, re-applied to the restored text with the rebase rule below.
- **The file changed outside the app.** Before writing, main re-reads the file, as `applyOne` does now. If it no longer matches the review's base text, main re-applies the remaining spots to the new text when each spot's original text is still found exactly once, the same rule as today's stacked edits. Otherwise the review ends with today's `CHANGED_SINCE_PROPOSAL` message. Nothing is written. The message shows in the chat's files changed box, and in a notice above the file's text (with a Dismiss button) until the writer dismisses it, types, or a new review starts for that file.

### One review per file

Main keeps **at most one review per file**: the file's text on disk (the base) and the AI's proposed text, with its spots. This replaces today's one-proposal-per-edit store (`src/main/ai/proposals.ts`).

- **More edits to a file under review join that review** *(Claude's call)*. While a file has a review waiting, the AI's file tools read that file with the waiting changes applied, so the model sees its own proposed version, and a new edit is built on top of it. The review then shows the combined spots from base to latest. This holds across tabs: two chats editing the same file add to the same review.
- **Spots and chats** *(Claude's call)*. Spots are always a plain block diff from base to latest, so two edits that touch the same or neighbouring blocks become one spot. Each spot keeps a list of the chats whose edits touched it, which can be more than one. Rejecting a spot puts those blocks back to the base text, which drops every chat's change there. A chat's files changed box counts the spots it touched. Closing a tab with **Reject them** rejects every waiting spot that chat touched, even if another chat touched it too.
- **Statuses are saved in the chat file** on the reply message *(Claude's call)*. Main becomes the only writer of chat files: the renderer's `saveChat` and main's status updates go through one save queue per chat in main, so they can't overwrite each other. Because the review lives in main and not in the open tab, deciding a spot while its chat is in a closed tab still updates that chat's file. This also fixes today's gap where switching threads during an Accept left the card `pending`.
- **What's stored** *(Claude's call)*. Each reply message gets one entry per file, `{ relPath, kind, status, error?, reviewId? }`, where `status` is `pending`, `accepted`, `rejected`, `partly-accepted`, `failed` or `undone`. "No longer available" isn't stored: it's shown for a `pending` entry that has no live review. Old `proposals` entries are read as these entries when a chat loads. Each review gets an id when it is created, and a status from main names its review, so it moves only that review's entries. An entry with no `reviewId` (saved before review ids) is matched by path. `proposalNote` becomes one line per file, for example `[Suggested changes to canon/mara.md: partly accepted]`.
- **The writer's unsaved typing** *(Claude's call)*. The renderer flushes unsaved typing (`flushAll`) before each chat request starts, so the AI's tools read what the writer sees. If the writer types during the reply and that text is flushed when the file enters review, main re-applies the review to the flushed text at once, using the rebase rule below. If that fails, the review ends with `CHANGED_SINCE_PROPOSAL` before any spot is shown. The writer's words always win.
- **The rebase rule for spots** *(Claude's call)*. Main finds each waiting spot's base blocks in the new text together with the unchanged block just before and just after it. A pure insertion is placed by those neighbouring blocks. A spot is re-applied only when that run is found exactly once. If any waiting spot can't be placed, the whole review ends with `CHANGED_SINCE_PROPOSAL` and nothing is written.
- **Renaming, moving, trashing or protecting a file in review** *(Claude's call)*. The action first asks inside the app: "This file has AI changes waiting. They'll be rejected." On confirm, the review is rejected and then the action runs. The file tree actions (`useFileActions`) and the protect action check the paths in `getReviewState().reviews`, which the renderer already holds, and for folders they check every file under the folder. (The planned `hasReview(relPath)` channel wasn't needed.) Main also rejects any review at the moved, trashed or protected paths after the action succeeds, as a backstop.
- Reviews are dropped when the project closes or switches, as proposals are today (`clear`).

### Quitting

Waiting reviews are held in memory only and are lost when the app quits. Nothing reaches the disk, so the files stay as they were. The next time the chat opens, those rows show "No longer available" *(Claude's call)*.

## Constraints

- The renderer touches the disk only through `window.canonball`. New channels (`deleteChat`, the review channels, tab memory) are validated in main like the existing ones.
- `contextIsolation: true`, `nodeIntegration: false`.
- The app never writes a file the writer didn't change. Opening, switching or closing tabs writes nothing into the project.
- No emoji or emoji-like glyphs as icons. The clock, ＋, × and arrows are drawn icons (`icons.tsx`), like the gear.
- Tests sit next to the code as `*.test.ts(x)` (Vitest).
- TipTap free, open-source packages only.

## Left to the builder

- How review mode is built in the editor: decorations on the live TipTap editor in a read-only state, or a separate read-only TipTap view of the combined text. The writer must see formatted text with the colours above, and nothing must autosave during review.
- How spots get stable ids, and the exact IPC shape for the review (for example `getReview(relPath)`, `acceptSpot(relPath, spotId)`, `rejectSpot`, `acceptAll`, `rejectAll`, plus an event when a review changes).
- How per-tab state is held in the renderer (one `ChatPanel` per tab kept mounted, or state lifted into a store). Background tabs must keep receiving their stream events.
- The exact theme colour values, as long as removed text reads reddish and added text greenish in both themes.
- Screen-reader labels for the review bar, spots and tabs. Tabs should use the ARIA tab pattern.
- Updating `OPEN_WORK.md` known gaps that this design closes or changes, including the Phase 5 "switching threads during an Accept" gap and the proposal-card notes.
