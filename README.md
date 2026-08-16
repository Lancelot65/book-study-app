# book-study-app

A local web app for studying EPUB books. Read an EPUB, take structured per-page notes, highlight text, and chat with an AI about the current page.

## Features

- **Read EPUBs** in a paginated reader (epub.js), independent of window size and typography
- **Per-page notes** — one markdown field per page, split into titled sections
- **Highlights** — select text to highlight and store it with your notes, color-coded per section
- **Per-page AI chat** — multi-turn conversation about the current page via any OpenAI-compatible endpoint
- **Reading settings** — text size, line height, column width, and typeface
- **Light/dark themes**, focus mode, and keyboard shortcuts

## Getting started

```bash
npm install
npm start   # or: npm run dev
```

Then open http://localhost:3000.

Upload a `.epub` file, then configure your AI provider (base URL, model, API key) in the sidebar.

## Stack

- **Backend**: minimal Express server (no build step)
- **Frontend**: vanilla JS/HTML/CSS, no bundler
- **Data**: flat JSON files under `data/` (books, per-book notes, AI config)

## Notes

- All state is stored locally on disk under `data/` (gitignored — includes your plaintext API key).
- The server has no auth; only run it on a machine you trust.