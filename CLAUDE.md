# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project overview

"book-study-app": a local web app for studying EPUB books with per-page notes (a single markdown field split into titled sections), persistent highlights in the book, and a per-page AI chat via an OpenAI-compatible endpoint. No build step, no test suite, no linter — a minimal Express backend serving a vanilla JS/HTML/CSS frontend.

## Commands

- Install deps: `npm install` (at the repo root, next to `server.js`)
- Run the server: `npm start` or `npm run dev` (both just run `node server.js`) — serves on `http://localhost:3000` (override with `PORT`)
- No tests, lint or build scripts. Manual verification is done with Playwright driving a real browser (`npm i playwright` in a scratch dir, browsers already cached under `~/.cache/ms-playwright`). Re-run that kind of check by hand after touching `openEpub`, the selection flow, pagination, or the keyboard shortcuts — those are the parts that fail silently rather than throwing.

## Architecture

- `server.js` — single-file Express backend. All state is flat files under `data/` (gitignored, created on boot):
  - `data/books/` — uploaded EPUB files, stored under a `crypto.randomUUID()` filename (`.epub` extension preserved); this UUID (minus extension) is the book's `id` everywhere. Upload is restricted to `.epub` at the `multer` `fileFilter` level (200MB size limit, multer v2).
  - `data/notes/<bookId>.json` — per-book notes, keyed by page (`{ bookId, title, pages: { "<n>": { freeform, chat: [{role, content}], highlights: [{cfi, text, section}] } }, lastPage }`). Created at upload time, fully overwritten on every `PUT /api/books/:id/notes` (the frontend always sends the full `pages` object plus `lastPage`). `chat` and `highlights` ride along in the same object/save path as `freeform` — there is no separate storage mechanism for either.
  - `data/config.json` — AI provider config (`baseUrl`, `model`, `apiKey`). `GET /api/config` strips `apiKey` and returns `apiKeySet: true/false` instead; `PUT /api/config` only overwrites `apiKey` if a non-empty value is sent, so the key persists across settings edits that don't touch it.
  - `GET /api/books/:id/file.epub` serves the raw file. **The `.epub` suffix is load-bearing, not cosmetic**: `epub.js` infers archived-vs-unpacked book type purely from the URL's file extension (its `determineType()`); serving from an extension-less path makes it misdetect the book and silently fail to open. Any route serving the book binary to the client must keep a real `.epub`-ending path.
  - `requireValidId` middleware (`/^[A-Za-z0-9_-]+$/`) guards every `:id` route — `bookNotesFile()`/the file route build a filesystem path directly from `req.params.id`, so an unvalidated id is a path-traversal write/read primitive.
  - A catch-all error-handling middleware (4-arg, registered last) turns thrown errors — notably multer's `fileFilter` rejection and size-limit errors — into JSON. Without it Express's default HTML error page breaks the frontend's `res.json()` parsing on upload failures.
  - `POST /api/ai/chat` is the only AI route: it takes `{ chapterTitle, chapterText, messages }`, injects the page text into a system prompt, and forwards up to the last 20 messages of history to the model (the *request* is bounded this way — the stored/displayed history on the client is separately capped at `CHAT_HISTORY_LIMIT` in `app.js`). `requireAiConfig`/`callAiProvider`/`handleAiError` support it.
- `public/` — static frontend, no framework, no bundler (served directly by `express.static`). `app.js` holds all client logic, keyed off a single `state` object and an `els` cache of DOM references (top of the file).

### Paging model — read this before touching navigation

Two different page numbers coexist, and conflating them is the easiest way to corrupt notes:

- **Location index** (`state.currentPage`, 0-based, `state.totalPages` of them) comes from `book.locations.generate(PAGE_CHARS)` — a split every 1500 characters. It is independent of window size and typography, and **it is the key notes are stored under** (`state.notes.pages[String(currentPage)]`). The progress bar, its annotated-page ticks, and `showPage()` all work in this space.
- **Visual page number** (`globalPageNumber()`) is what the toolbar and the notes header *display*. It is computed from `state.sectionPageTotals` — the rendered page count of each spine section, measured by `computeSectionPageCounts()` in a hidden off-screen rendition. It changes with the container width and the reading settings, so it is recomputed (debounced, cached per book+size+typography) whenever either changes. `goToPage()` works in this space.

They do not coincide: the displayed "Page 4" is not the notes key `4`. Changing `PAGE_CHARS` or the chaptering/paging algorithm invalidates all existing notes.

### Frontend flows

- Books render via `epub.js` (loaded from CDN with its `jszip` dependency) into an **iframe** (`#epub-container`). The EPUB bytes are fetched once and kept in `state.epubBuffer`, reused (sliced) by the hidden counting rendition.
- **Reading settings** (`#reading-popover`, `Aa` button / `a`): text size, line height, column width and typeface, stored in `localStorage`. Typography is injected into the book's own document via `rendition.themes.default(readingRules())` with `!important` values — most EPUBs ship element-level CSS that plain overrides lose to. epub.js *appends* to its keyed `<style>` node instead of replacing it, so `applyReadingTheme()` wipes it first. Column width is applied as a `max-width` on `#epub-container` (parent side), not as padding inside the book: epub.js paginates to the container width, so this also drives the page counts.
- Any layout change (splitter drag, sidebar toggle, focus mode, window resize) goes through `onViewportChanged()`, which re-anchors the rendition on the current page's CFI — epub.js otherwise reflows the reader several pages away from where it was — and schedules a repagination.
- **Notes**: one markdown string per page (`freeform`) whose `### <header>` lines delimit sections; `parseSections`/`normalizeSections`/`serializeSections` render it as one auto-growing textarea per section and re-serialize on every keystroke. `NOTE_SECTIONS` is the canonical list, extra sections found in stored text are preserved and appended, and `SECTION_ALIASES` merges the legacy `### Note` into `### Free notes`. Pages that were merely visited are dropped at save time by `nonEmptyPages()`, so the notes file only grows with real content.
- **Text selection → quick add**: because the book content lives inside an iframe, it is invisible to `document.getSelection()`/`mouseup` on the parent page. This is wired through `rendition.on('selected', (cfiRange, contents) => ...)` (epub.js's own cross-frame-aware event), which supplies `contents.window`/`contents.document`. Positioning the popup requires adding the iframe's own `getBoundingClientRect()` offset to the in-iframe selection rect. Any change that reverts to a plain `document`-level listener will silently stop working — it won't error, the popup simply never appears.
- **Highlights**: quick-adding a selection also stores `{cfi, text, section}` on the page and calls `rendition.annotations.highlight(...)`, colored per section. All of a book's highlights are attached once after opening; epub.js injects them as sections render. Colors depend on the theme (`multiply` in light, `screen` in dark), so `refreshHighlights()` detaches and re-attaches them on theme change. Clicking one opens `#highlight-popup` — anchored top-center of the reader, *not* at the click: marks-pane clones the click event through `Object.assign`, which drops `clientX`/`clientY`, so event coordinates are unusable.
- **Keyboard shortcuts** (`handleKeydown`: ←/→, `g`, `n`, `c`, `a`, `f`, `s`, `?`, `Esc`) are registered twice: once on the parent `document`, and once via `rendition.on('keydown', ...)` — same reasoning as selection, since keystrokes while focus is inside the epub iframe don't bubble to the parent document. Single-letter shortcuts bail out when focus is in a textarea/input.
- **AI chat** is a tab of the right panel (not an overlay), per-page and multi-turn; history lives in `getPageNotes().chat` and rides the same `scheduleSave()`/`saveNotes()` path as the notes. Replies are rendered by a small markdown renderer that builds DOM nodes — never `innerHTML`, since the text comes from an external provider. Each reply has "→ Summary" / "→ Notes" buttons that insert it into a note section. Sending a message calls `getCurrentPageText()` to re-supply page context on every turn, since the server keeps no session state.
- Theme (light/dark) is stored in `localStorage` and applied both to the shell (`html[data-theme]` CSS variables) and to the book content via `rendition.themes.override(...)` — a dark toggle that only restyled the app shell and left the reading pane white would be a half-fix.
- `index.html` / `style.css` — sidebar (search + book list + upload + theme + AI settings, the single home for all of those) + header (title/chapter, reading settings, focus mode, shortcuts) + a draggable splitter between the reader and the right panel (Notes / AI Chat tabs). Focus mode (`body.focus-mode`) hides the sidebar, splitter and right panel.

## Notes for changes

- `data/` (books, notes, config incl. plaintext API key) is gitignored — never assume it's absent or suggest committing it. There is no git repository at all, so there is no undo: copy `public/` before a large rewrite.
- The server listens on all interfaces; `/api/ai/chat` has no auth, so anyone who can reach the port can spend the configured API key.
- PDF support was removed; only `.epub` is accepted end-to-end (upload filter, listing filter, frontend accept attribute). `data/books/` may still contain leftover non-epub files — `GET /api/books` filters those out, but they aren't cleaned up.
- Books without a table of contents (no NCX, no nav document) exist in the wild — `buildSectionLabels()` falls back to an empty chapter label and the CSS collapses the line. Don't assume `book.navigation.toc` is populated.
