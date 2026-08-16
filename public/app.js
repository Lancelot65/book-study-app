const state = {
  bookId: null,
  currentPage: 0,
  totalPages: 0,
  notes: { pages: {} },
  epubBook: null,
  epubRendition: null,
  epubBuffer: null,
  saveTimer: null,
  pendingSelectionText: null,
  pendingSelectionCfi: null,
  pendingSelectionWindow: null,
  chatPending: false,
  sectionPageTotals: [],
  globalTotal: 0,
  currentSectionIndex: 0,
  displayedPage: 0,
  sectionLabels: [],
  sections: [],
  preamble: '',
  renderedPageKey: null,
  activeTab: 'notes',
  activeHighlight: null,
  repaginateTimer: null,
  currentPageAnnotated: false,
  counter: null,
  reading: null
};

// Number of characters per page. Determines the book's stable (CFI) page
// split, independent of window size or font, so page numbers and the notes
// attached to them stay stable across sessions.
const PAGE_CHARS = 1500;

// Max number of chat messages kept per page (stored in the book's notes).
// Purely a local storage limit; the history sent to the model is bounded
// separately on the server side.
const CHAT_HISTORY_LIMIT = 60;

// Canonical note sections. The notes of a page are stored as a single markdown
// string (`freeform`) whose `### <header>` lines delimit these sections; the UI
// renders one titled textarea per section and re-serializes on every edit, so
// the stored format stays plain markdown.
const NOTE_SECTIONS = [
  'Summary',
  'Keywords / vocabulary',
  'Citations',
  'New elements / characters / info',
  'Free notes'
];

// Older notes used "### Note" for what is now "### Free notes"; merged on read
// so the two never coexist as duplicate sections.
const SECTION_ALIASES = { 'Note': 'Free notes' };

// Everything that varies per section lives here and nowhere else: the short
// label, the color (chips, highlights, quick-add buttons), the placeholder,
// whether the section gets a quick-add button (and under which label), how
// added text is formatted, and whether an AI reply can be inserted into it.
const SECTION_META = {
  'Summary': {
    short: 'Summary', color: '#8b5cf6',
    hint: 'What this page says, in your own words', chatInsert: true
  },
  'Keywords / vocabulary': {
    short: 'Keywords', color: '#3b82f6',
    hint: 'Terms worth remembering', quickAdd: 'Keyword'
  },
  'Citations': {
    short: 'Citations', color: '#f59e0b',
    hint: 'Passages to keep', quickAdd: 'Quote', format: (text) => `« ${text} »`
  },
  'New elements / characters / info': {
    short: 'Elements', color: '#10b981',
    hint: 'Who or what appears here', quickAdd: 'New element'
  },
  'Free notes': {
    short: 'Notes', color: '#ec4899',
    hint: 'Anything else', quickAdd: 'Note', chatInsert: true
  }
};
const DEFAULT_SECTION_COLOR = '#9b9a97';

function sectionMeta(header) {
  return SECTION_META[header] || {};
}

function sectionColor(header) {
  return sectionMeta(header).color || DEFAULT_SECTION_COLOR;
}

function sectionShort(header) {
  return sectionMeta(header).short || header;
}

function sectionsWith(flag) {
  return NOTE_SECTIONS.filter(h => SECTION_META[h][flag]);
}

// columnWidth caps the width of the reading column (in px) so lines stay a
// comfortable length when the reader pane is wide — MAX_COLUMN means "no cap".
const MAX_COLUMN = 1600;
const READING_DEFAULTS = { fontSize: 100, lineHeight: 16, columnWidth: 800, font: 'default' };
const FONT_STACKS = {
  serif: 'Georgia, "Iowan Old Style", "Times New Roman", serif',
  sans: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", sans-serif'
};

let allBooks = [];

// Cache of per-section visual page counts, keyed by book id + container size +
// typography. Page counts only depend on the book content, the container
// dimensions and the reading settings, so returning to a previous combination
// skips the expensive hidden-rendition counting pass.
const sectionPageTotalsCache = new Map();
// Bounded: one entry per distinct size/typography combination visited.
const CACHE_LIMIT = 12;

const $ = (id) => document.getElementById(id);

// Minimal inline icons (SVG, stroke inherits the text color).
const svg = (inner, fill) =>
  `<svg viewBox="0 0 24 24" width="16" height="16" ${fill ? 'fill="currentColor" stroke="none"' : 'fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"'} aria-hidden="true">${inner}</svg>`;
const MOON_ICON = svg('<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>');
const SUN_ICON = svg('<circle cx="12" cy="12" r="4"/><line x1="12" y1="2" x2="12" y2="5"/><line x1="12" y1="19" x2="12" y2="22"/><line x1="2" y1="12" x2="5" y2="12"/><line x1="19" y1="12" x2="22" y2="12"/><line x1="4.93" y1="4.93" x2="7" y2="7"/><line x1="17" y1="17" x2="19.07" y2="19.07"/><line x1="4.93" y1="19.07" x2="7" y2="17"/><line x1="17" y1="7" x2="19.07" y2="4.93"/>');
const BOOK_ICON = svg('<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/>');
const TRASH_ICON = svg('<path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/>');

const els = {
  bookSearch: $('book-search'),
  bookUpload: $('book-upload'),
  sidebarUploadBtn: $('sidebar-upload-btn'),
  sidebarSettingsBtn: $('sidebar-settings-btn'),
  sidebarToggle: $('sidebar-toggle'),
  sidebar: $('sidebar'),
  themeToggle: $('theme-toggle'),
  bookList: $('book-list'),
  bookTitle: $('book-title'),
  chapterLabel: $('chapter-label'),
  readingBtn: $('reading-btn'),
  focusBtn: $('focus-btn'),
  shortcutsBtn: $('shortcuts-btn'),
  readingPopover: $('reading-popover'),
  shortcutsPopover: $('shortcuts-popover'),
  bookToolbar: $('book-toolbar'),
  prevPage: $('prev-page'),
  nextPage: $('next-page'),
  pageIndicator: $('page-indicator'),
  progressWrap: $('progress-wrap'),
  progressFill: $('progress-fill'),
  progressTicks: $('progress-ticks'),
  gotoPopup: $('goto-popup'),
  gotoInput: $('goto-input'),
  gotoGo: $('goto-go'),
  emptyState: $('empty-state'),
  epubContainer: $('epub-container'),
  leftPanel: $('left-panel'),
  splitter: $('splitter'),
  main: document.querySelector('main'),
  selectionPopup: $('selection-popup'),
  highlightPopup: $('highlight-popup'),
  notesEmpty: $('notes-empty'),
  notesPanel: $('notes-panel'),
  notesPageTitle: $('notes-page-title'),
  sectionNav: $('section-nav'),
  noteSections: $('note-sections'),
  saveStatus: $('save-status'),
  chatView: $('chat-view'),
  chatMessages: $('chat-messages'),
  chatPageLabel: $('chat-page-label'),
  chatInput: $('chat-input'),
  chatSendBtn: $('chat-send-btn'),
  toast: $('toast'),
  settingsModal: $('settings-modal'),
  cfgBaseUrl: $('cfg-baseUrl'),
  cfgApiKey: $('cfg-apiKey'),
  cfgModel: $('cfg-model'),
  cfgSave: $('cfg-save'),
  cfgCancel: $('cfg-cancel'),
  cfgStatus: $('cfg-status'),
  rsFontSize: $('rs-fontsize'),
  rsLineHeight: $('rs-lineheight'),
  rsColumn: $('rs-column'),
  rsFont: $('rs-font'),
  rsReset: $('rs-reset'),
  rsStatus: $('rs-status')
};

async function api(path, options = {}) {
  const res = await fetch(path, options);
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.error || res.statusText);
  }
  return res.json();
}

// Book titles default to the uploaded filename, which usually carries
// underscores and a source tag ("EMILE_ZOLA-Loeuvre-[Atramenta.net]").
// Cleaned for display only — the stored title is left untouched.
function prettyTitle(title) {
  return String(title || '')
    .replace(/\[[^\]]*\]|\([^)]*\)/g, ' ')
    .replace(/_+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s\-–—]+|[\s\-–—]+$/g, '')
    || String(title || '');
}

// A button prefixed with a colored section dot — used by the section chips,
// the selection quick-add popup and the chat insert actions.
function dotButton(color, label, data = {}) {
  const btn = document.createElement('button');
  const dot = document.createElement('span');
  dot.className = 'dot';
  dot.style.background = color;
  btn.appendChild(dot);
  btn.appendChild(document.createTextNode(label));
  Object.assign(btn.dataset, data);
  return btn;
}

let toastTimer = null;
function toast(message) {
  els.toast.textContent = message;
  els.toast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.add('hidden'), 1800);
}

// ---------- Theme ----------

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  localStorage.setItem('theme', theme);
  $('theme-toggle-icon').innerHTML = theme === 'dark' ? SUN_ICON : MOON_ICON;
  $('theme-toggle-label').textContent = theme === 'dark' ? 'Light theme' : 'Dark theme';
  applyEpubTheme(theme);
  refreshHighlights();
}

function applyEpubTheme(theme) {
  if (!state.epubRendition) return;
  if (theme === 'dark') {
    state.epubRendition.themes.override('color', cssVar('--text'));
    state.epubRendition.themes.override('background', cssVar('--bg'));
  } else {
    state.epubRendition.themes.override('color', '');
    state.epubRendition.themes.override('background', '');
  }
}

function cssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function isDark() {
  return document.documentElement.dataset.theme === 'dark';
}

els.themeToggle.addEventListener('click', () => {
  applyTheme(isDark() ? 'light' : 'dark');
});

const savedTheme = localStorage.getItem('theme')
  || (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
applyTheme(savedTheme);

// ---------- Reading settings (typography) ----------

function loadReadingSettings() {
  let saved = {};
  try {
    saved = JSON.parse(localStorage.getItem('readingSettings') || '{}');
  } catch {
    saved = {};
  }
  state.reading = { ...READING_DEFAULTS, ...saved };
}

function saveReadingSettings() {
  localStorage.setItem('readingSettings', JSON.stringify(state.reading));
}

// CSS injected into the book's own document. Values carry !important because
// most EPUBs ship their own stylesheet with element-level rules.
function readingRules() {
  const s = state.reading;
  const lh = (s.lineHeight / 10).toFixed(1);
  const rules = {
    'html': { 'font-size': s.fontSize + '% !important' },
    'body': { 'line-height': lh + ' !important' },
    'p, li, blockquote, td, div': { 'line-height': lh + ' !important' }
  };
  if (s.font !== 'default' && FONT_STACKS[s.font]) {
    rules['body, p, li, blockquote, td, div, span, h1, h2, h3, h4, h5, h6'] = {
      'font-family': FONT_STACKS[s.font] + ' !important'
    };
  }
  return rules;
}

// epub.js appends to a single keyed <style> node instead of replacing it, so
// the previous rules are wiped first to keep the injected sheet from growing.
function applyReadingTheme(rendition) {
  if (!rendition) return;
  try {
    rendition.getContents().forEach((contents) => {
      const node = contents.document && contents.document.getElementById('epubjs-inserted-css-default');
      if (node) node.textContent = '';
    });
  } catch {
    // no contents rendered yet
  }
  rendition.themes.default(readingRules());
}

// The reading column is capped on the container rather than inside the book:
// epub.js paginates to the container width, so this also drives page counts.
function applyColumnWidth() {
  const w = state.reading.columnWidth;
  els.epubContainer.style.maxWidth = w >= MAX_COLUMN ? 'none' : w + 'px';
}

function columnLabel(w) {
  return Number(w) >= MAX_COLUMN ? 'Full' : w + 'px';
}

// One row per slider: which setting it drives and how its value reads.
// `input` only refreshes the label (cheap); `change` (fires on release) is what
// triggers the reflow and the repagination.
const READING_CONTROLS = [
  { el: els.rsFontSize, out: $('rs-fontsize-val'), key: 'fontSize', fmt: (v) => v + '%' },
  { el: els.rsLineHeight, out: $('rs-lineheight-val'), key: 'lineHeight', fmt: (v) => (v / 10).toFixed(1) },
  { el: els.rsColumn, out: $('rs-column-val'), key: 'columnWidth', fmt: columnLabel }
];

function syncReadingControls() {
  const s = state.reading;
  for (const c of READING_CONTROLS) {
    c.el.value = s[c.key];
    c.out.textContent = c.fmt(s[c.key]);
  }
  els.rsFont.querySelectorAll('button').forEach(b => {
    b.classList.toggle('active', b.dataset.font === s.font);
  });
}

// Applies the current typography, then hands the reflow to onViewportChanged —
// re-anchoring on the current page and repaginating is the same recipe used
// after any layout change.
function applyReadingAndReflow() {
  saveReadingSettings();
  syncReadingControls();
  applyColumnWidth();
  if (!state.epubRendition) return;
  applyReadingTheme(state.epubRendition);
  onViewportChanged();
}

for (const c of READING_CONTROLS) {
  c.el.addEventListener('input', () => { c.out.textContent = c.fmt(c.el.value); });
  c.el.addEventListener('change', () => {
    state.reading[c.key] = Number(c.el.value);
    applyReadingAndReflow();
  });
}

els.rsFont.addEventListener('click', (e) => {
  const btn = e.target.closest('button');
  if (!btn) return;
  state.reading.font = btn.dataset.font;
  applyReadingAndReflow();
});

els.rsReset.addEventListener('click', () => {
  state.reading = { ...READING_DEFAULTS };
  applyReadingAndReflow();
});

// ---------- Popovers ----------
// One registry for every mutually-exclusive floating menu, so "open one",
// "close them all", "close on outside click" and "is anything open" all read
// from the same list instead of each enumerating the popovers by hand.

const POPOVERS = [
  { el: els.readingPopover, trigger: els.readingBtn },
  { el: els.shortcutsPopover, trigger: els.shortcutsBtn },
  { el: els.gotoPopup, trigger: els.pageIndicator }
];

function togglePopover(popover) {
  const opening = popover.classList.contains('hidden');
  hideAllPopovers();
  if (opening) popover.classList.remove('hidden');
}

function hideAllPopovers() {
  for (const { el } of POPOVERS) el.classList.add('hidden');
}

function anyPopoverOpen() {
  return POPOVERS.some(({ el }) => !el.classList.contains('hidden'));
}

// Everything transient over the reader: popovers plus the two selection-driven
// popups, which are not mutually exclusive with the menus but die on the same
// events (page turn, Escape).
function hideOverlays() {
  hideAllPopovers();
  hideSelectionPopup();
  hideHighlightPopup();
}

els.readingBtn.addEventListener('click', () => togglePopover(els.readingPopover));
els.shortcutsBtn.addEventListener('click', () => togglePopover(els.shortcutsPopover));

// ---------- Library (sidebar) ----------

async function loadBookList() {
  // The display title and the search haystack are derived once per book, not
  // per render — renderBookList runs on every search keystroke.
  allBooks = (await api('/api/books')).map(b => {
    const pretty = prettyTitle(b.title);
    return { ...b, pretty, haystack: (b.title + ' ' + pretty).toLowerCase() };
  });
  renderBookList(allBooks);
}

function renderBookList(books) {
  els.bookList.innerHTML = '';
  if (!books.length) {
    const empty = document.createElement('div');
    empty.className = 'book-list-empty';
    empty.textContent = allBooks.length ? 'No results.' : 'No books imported.';
    els.bookList.appendChild(empty);
    return;
  }
  for (const b of books) {
    const item = document.createElement('div');
    item.className = 'book-item';
    item.dataset.id = b.id;
    item.title = b.pretty;
    const icon = document.createElement('span');
    icon.className = 'book-item-icon';
    icon.innerHTML = BOOK_ICON;
    const label = document.createElement('span');
    label.className = 'book-item-label';
    label.textContent = b.pretty;
    const del = document.createElement('button');
    del.className = 'book-item-delete';
    del.title = 'Delete';
    del.innerHTML = TRASH_ICON;
    del.addEventListener('click', (e) => deleteBook(b.id, e));
    item.appendChild(icon);
    item.appendChild(label);
    item.appendChild(del);
    els.bookList.appendChild(item);
  }
  highlightActiveBook();
}

function highlightActiveBook() {
  els.bookList.querySelectorAll('.book-item').forEach(item => {
    item.classList.toggle('active', item.dataset.id === state.bookId);
  });
}

async function deleteBook(id, event) {
  event.stopPropagation();
  const book = allBooks.find(b => b.id === id);
  const title = book ? book.pretty : id;
  if (!confirm(`Delete the book « ${title} » and all its notes?`)) return;
  try {
    await api(`/api/books/${id}`, { method: 'DELETE' });
    await loadBookList();
    if (state.bookId === id) closeBook();
  } catch (err) {
    alert('Error while deleting: ' + err.message);
  }
}

els.bookSearch.addEventListener('input', () => {
  const q = els.bookSearch.value.trim().toLowerCase();
  const filtered = q ? allBooks.filter(b => b.haystack.includes(q)) : allBooks;
  renderBookList(filtered);
});

els.sidebarUploadBtn.addEventListener('click', () => els.bookUpload.click());

els.bookList.addEventListener('click', async (e) => {
  const item = e.target.closest('.book-item');
  if (!item) return;
  await openBook(item.dataset.id);
});

els.bookUpload.addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const formData = new FormData();
  formData.append('book', file);
  formData.append('title', file.name.replace(/\.[^.]+$/, ''));
  const res = await fetch('/api/books', { method: 'POST', body: formData });
  if (!res.ok) {
    alert('Error while importing: ' + (await res.json()).error);
    return;
  }
  const book = await res.json();
  await loadBookList();
  await openBook(book.id);
  e.target.value = '';
});

// ---------- Book / page rendering ----------

// Returns the shell to its "no book open" state. Panel visibility is delegated
// to setTab so there is one definition of what is shown without a book.
function closeBook() {
  state.bookId = null;
  state.notes = { pages: {} };
  state.epubBook = null;
  state.epubRendition = null;
  state.epubBuffer = null;
  state.currentPage = 0;
  state.totalPages = 0;
  state.globalTotal = 0;
  state.sectionLabels = [];
  state.sectionPageTotals = [];
  state.sections = [];
  state.renderedPageKey = null;
  destroyCounter();
  els.bookTitle.textContent = 'Book study';
  els.chapterLabel.textContent = '';
  els.epubContainer.classList.add('hidden');
  els.bookToolbar.classList.add('hidden');
  els.emptyState.classList.remove('hidden');
  highlightActiveBook();
  setTab(state.activeTab);
}

async function openBook(id) {
  state.bookId = id;
  state.renderedPageKey = null;
  highlightActiveBook();
  state.notes = await api(`/api/books/${id}/notes`);
  if (!state.notes.pages) state.notes.pages = {};
  const listed = allBooks.find(b => b.id === id);
  els.bookTitle.textContent = state.notes.title ? prettyTitle(state.notes.title) : ((listed && listed.pretty) || 'Book');
  els.emptyState.classList.add('hidden');
  els.bookToolbar.classList.remove('hidden');
  els.notesEmpty.classList.add('hidden');
  setTab(state.activeTab);
  await openEpub(id);
  const startPage = Math.min(state.notes.lastPage || 0, state.totalPages - 1);
  await showPage(Math.max(0, startPage));
  applyHighlights();
  renderProgressTicks();
}

async function openEpub(id) {
  destroyCounter();
  els.epubContainer.classList.remove('hidden');
  els.epubContainer.innerHTML = '';
  const url = `/api/books/${id}/file.epub`;
  // Fetch the bytes once and reuse them for both the visible book and the
  // hidden counting rendition, avoiding a second network fetch of the EPUB.
  const buf = await (await fetch(url)).arrayBuffer();
  state.epubBuffer = buf;
  state.epubBook = ePub(buf);
  await state.epubBook.ready;
  state.epubRendition = state.epubBook.renderTo(els.epubContainer, {
    width: '100%',
    height: '100%',
    spread: 'none'
  });
  applyReadingTheme(state.epubRendition);
  applyEpubTheme(document.documentElement.dataset.theme);
  state.epubRendition.on('selected', handleEpubSelection);
  state.epubRendition.on('keydown', handleKeydown);
  state.epubRendition.on('relocated', handleRelocated);
  state.epubRendition.hooks.content.register((contents) => {
    contents.document.addEventListener('mousedown', hideSelectionPopup);
  });
  buildSectionLabels();
  // Stable page split of the book (CFI): deterministic, independent of window
  // size or font. totalPages = number of generated locations.
  try {
    await state.epubBook.locations.generate(PAGE_CHARS);
    state.totalPages = state.epubBook.locations.length();
  } catch {
    state.totalPages = 0;
  }
  if (state.totalPages === 0) {
    const spineLen = state.epubBook.spine.spineItems.length || 1;
    state.totalPages = spineLen;
  }
  await computeSectionPageCounts();
}

// Maps every spine index to the closest preceding table-of-contents label, so
// the header can name the chapter currently on screen.
function buildSectionLabels() {
  const byHref = new Map();
  const walk = (items) => {
    for (const item of items || []) {
      const href = (item.href || '').split('#')[0];
      if (href && item.label) {
        const label = item.label.trim();
        if (!byHref.has(href)) byHref.set(href, label);
        const base = href.split('/').pop();
        if (base && !byHref.has(base)) byHref.set(base, label);
      }
      if (item.subitems) walk(item.subitems);
    }
  };
  const nav = state.epubBook.navigation;
  walk(nav && nav.toc);
  const labels = [];
  let last = '';
  for (const section of state.epubBook.spine.spineItems) {
    const href = (section.href || '').split('#')[0];
    const label = byHref.get(href) || byHref.get(href.split('/').pop());
    if (label) last = label;
    labels[section.index] = last;
  }
  state.sectionLabels = labels;
}

// The off-screen book used to measure page counts. It is created once per open
// book and kept alive: repagination happens on every layout or typography
// change, and rebuilding it would mean unzipping and re-parsing the whole EPUB
// each time.
async function ensureCounter() {
  if (state.counter) return state.counter;
  const container = document.createElement('div');
  container.className = 'measure-frame';
  document.body.appendChild(container);
  const book = ePub(state.epubBuffer.slice(0));
  await book.ready;
  const rendition = book.renderTo(container, { width: '100%', height: '100%', spread: 'none' });
  state.counter = { book, rendition, container };
  return state.counter;
}

function destroyCounter() {
  if (!state.counter) return;
  try { state.counter.rendition.destroy(); } catch {}
  try { state.counter.book.destroy(); } catch {}
  state.counter.container.remove();
  state.counter = null;
}

// Counts the number of rendered (visual) pages in each spine section, so the
// global page counter can advance by 1 per visual page regardless of how many
// PAGE_CHARS chunks each page spans. Cached per (book, container size,
// typography).
async function computeSectionPageCounts() {
  if (!state.epubBuffer) return;
  const s = state.reading;
  const width = els.epubContainer.clientWidth;
  const height = els.epubContainer.clientHeight;
  const key = `${state.bookId}|${width}x${height}|${s.fontSize}|${s.lineHeight}|${s.font}`;
  const cached = sectionPageTotalsCache.get(key);
  if (cached) {
    state.sectionPageTotals = cached.totals;
    state.globalTotal = cached.total;
    return;
  }

  setPaginating(true);
  try {
    const { book, rendition, container } = await ensureCounter();
    container.style.width = width + 'px';
    container.style.height = height + 'px';
    // Same typography and size as the visible rendition, otherwise the counts
    // would not match what is actually displayed.
    applyReadingTheme(rendition);
    try { rendition.resize(); } catch {}
    const totals = [];
    for (const section of book.spine.spineItems) {
      totals[section.index] = await displaySectionTotal(rendition, section.href);
    }
    state.sectionPageTotals = totals;
    state.globalTotal = totals.reduce((a, b) => a + (b || 0), 0);
    if (sectionPageTotalsCache.size >= CACHE_LIMIT) {
      sectionPageTotalsCache.delete(sectionPageTotalsCache.keys().next().value);
    }
    sectionPageTotalsCache.set(key, { totals, total: state.globalTotal });
  } catch {
    state.sectionPageTotals = [];
    state.globalTotal = 0;
  } finally {
    setPaginating(false);
  }
}

function setPaginating(on) {
  els.bookToolbar.classList.toggle('paginating', on);
  els.rsStatus.textContent = on ? 'Repaginating…' : '';
}

function displaySectionTotal(rendition, href) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (t) => {
      if (settled) return;
      settled = true;
      rendition.off('relocated', onRelocated);
      clearTimeout(timer);
      resolve(t);
    };
    const onRelocated = (loc) => {
      const t = loc && loc.start && loc.start.displayed ? loc.start.displayed.total : 0;
      finish(t);
    };
    const timer = setTimeout(() => finish(0), 4000);
    rendition.on('relocated', onRelocated);
    rendition.display(href);
  });
}

// Visual page counts depend on the container size and the typography, so any
// change to either invalidates them. Debounced: resizing a panel or dragging a
// slider fires continuously.
function scheduleRepaginate() {
  clearTimeout(state.repaginateTimer);
  state.repaginateTimer = setTimeout(async () => {
    if (!state.epubBook) return;
    await computeSectionPageCounts();
    updatePageUI();
  }, 600);
}

// Resizing reflows the book, which otherwise drops the reader a few pages away
// from where they were; re-anchoring on the current page's CFI keeps the place.
function onViewportChanged() {
  if (!state.epubRendition) return;
  const cfi = pageCfi(state.currentPage);
  try { state.epubRendition.resize(); } catch {}
  if (cfi) {
    Promise.resolve(state.epubRendition.display(cfi)).catch(() => {});
  }
  scheduleRepaginate();
}

let resizeTimer = null;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(onViewportChanged, 300);
});

function pageCfi(index) {
  if (!state.epubBook || !state.epubBook.locations) return null;
  try {
    return state.epubBook.locations.cfiFromLocation(index);
  } catch {
    return null;
  }
}

// Keeps the current page in sync with the actually-rendered visual page.
// Navigation is done with rendition.next()/prev() (visual pagination), and
// this handler derives the page index from the location of the visual page's
// start — so consecutive pages always advance on screen, even when a rendered
// page holds more than PAGE_CHARS characters.
function handleRelocated(location) {
  if (location && location.start) {
    if (typeof location.start.index === 'number') state.currentSectionIndex = location.start.index;
    if (location.start.displayed) {
      state.displayedPage = location.start.displayed.page;
    }
    if (typeof location.start.location === 'number') {
      state.currentPage = Math.max(0, Math.min(location.start.location, state.totalPages - 1));
    }
  }
  rememberPosition();
  updatePageUI();
}

// Persisting the last-read page is a navigation concern, not a rendering one:
// keeping it out of updatePageUI means a resize or a typography change can
// refresh the UI without writing to the notes file.
function rememberPosition() {
  if (!state.bookId) return;
  if (state.notes.lastPage === state.currentPage) return;
  state.notes.lastPage = state.currentPage;
  scheduleSave();
}

// Visual pages of every section before `idx`.
function pagesBefore(idx) {
  let total = 0;
  for (let i = 0; i < idx; i++) total += state.sectionPageTotals[i] || 0;
  return total;
}

// Global visual page number: pages of all preceding sections plus the current
// page within the current section.
function globalPageNumber() {
  const idx = state.currentSectionIndex;
  if (typeof idx !== 'number' || !state.sectionPageTotals.length) return state.currentPage + 1;
  return pagesBefore(idx) + (state.displayedPage || 1);
}

async function showPage(index) {
  if (!state.totalPages) return;
  state.currentPage = Math.max(0, Math.min(index, state.totalPages - 1));
  const cfi = pageCfi(state.currentPage);
  if (cfi) {
    await state.epubRendition.display(cfi);
  } else {
    await state.epubRendition.display();
  }
  rememberPosition();
  updatePageUI();
}

function updatePageUI() {
  const shown = globalPageNumber();
  const total = state.globalTotal || state.totalPages;
  els.pageIndicator.textContent = `${shown} / ${total}`;
  els.notesPageTitle.textContent = `Page ${shown} / ${total}`;
  els.chatPageLabel.textContent = state.bookId ? `Page ${shown} / ${total}` : '';
  els.chapterLabel.textContent = state.sectionLabels[state.currentSectionIndex] || '';
  els.prevPage.disabled = state.currentPage === 0;
  els.nextPage.disabled = state.currentPage === state.totalPages - 1;
  renderProgressFill();
  if (state.renderedPageKey !== String(state.currentPage)) {
    renderNotes();
    if (state.activeTab === 'chat') renderChatMessages();
  }
  hideOverlays();
}

function renderProgressFill() {
  const ratio = state.totalPages > 1 ? state.currentPage / (state.totalPages - 1) : 0;
  els.progressFill.style.width = (ratio * 100).toFixed(2) + '%';
}

// Scans every stored page, so it runs only when the set of annotated pages can
// have changed — not on every page turn and certainly not on every keystroke.
function renderProgressTicks() {
  const marks = annotatedPages();
  const signature = marks.join(',');
  if (els.progressTicks.dataset.signature === signature) return;
  els.progressTicks.dataset.signature = signature;
  els.progressTicks.innerHTML = '';
  for (const page of marks) {
    const tick = document.createElement('span');
    tick.className = 'progress-tick';
    tick.style.left = (state.totalPages > 1 ? (page / (state.totalPages - 1)) * 100 : 0) + '%';
    tick.dataset.page = page;
    tick.title = `Annotated page`;
    els.progressTicks.appendChild(tick);
  }
}

function annotatedPages() {
  const pages = state.notes.pages || {};
  return Object.keys(pages)
    .filter(k => pageHasContent(pages[k]))
    .map(Number)
    .filter(n => Number.isFinite(n))
    .sort((a, b) => a - b);
}

function pageHasContent(page) {
  if (!page) return false;
  if (page.highlights && page.highlights.length) return true;
  if (page.chat && page.chat.length) return true;
  return !noteIsEmpty(page.freeform);
}

function noteIsEmpty(text) {
  if (!text) return true;
  const parsed = parseSections(text);
  return !parsed.preamble && parsed.sections.every(s => !s.body);
}

els.prevPage.addEventListener('click', () => {
  if (state.epubRendition) state.epubRendition.prev();
});
els.nextPage.addEventListener('click', () => {
  if (state.epubRendition) state.epubRendition.next();
});

// Click anywhere on the progress bar to jump there; ticks jump to that page.
els.progressWrap.addEventListener('click', (e) => {
  if (!state.totalPages) return;
  const tick = e.target.closest('.progress-tick');
  if (tick) {
    showPage(Number(tick.dataset.page));
    return;
  }
  const rect = els.progressWrap.getBoundingClientRect();
  const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
  showPage(Math.round(ratio * (state.totalPages - 1)));
});

// ---------- Go to page ----------

// Jumps to a global visual page number: locate the section it falls in, display
// that section, then advance to the requested page within it.
async function goToPage(target) {
  if (!state.epubRendition || !state.sectionPageTotals.length) return;
  const total = state.globalTotal || state.totalPages;
  const p = Math.max(1, Math.min(Math.floor(target) || 1, total));

  let acc = 0;
  let sectionIndex = 0;
  for (let i = 0; i < state.sectionPageTotals.length; i++) {
    const t = state.sectionPageTotals[i] || 0;
    if (p <= acc + t) { sectionIndex = i; break; }
    acc += t;
  }
  const pageInSection = p - acc;

  const section = state.epubBook.spine.spineItems[sectionIndex];
  if (!section) return;
  await state.epubRendition.display(section.href);
  for (let i = 1; i < pageInSection; i++) {
    await state.epubRendition.next();
  }
  hideGotoPopup();
}

function showGotoPopup() {
  if (!state.bookId) return;
  hideAllPopovers();
  els.gotoInput.value = globalPageNumber();
  els.gotoPopup.classList.remove('hidden');
  els.gotoInput.focus();
  els.gotoInput.select();
}

function hideGotoPopup() {
  els.gotoPopup.classList.add('hidden');
}

els.pageIndicator.addEventListener('click', showGotoPopup);
els.gotoGo.addEventListener('click', () => goToPage(parseInt(els.gotoInput.value, 10)));
els.gotoInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    goToPage(parseInt(els.gotoInput.value, 10));
  } else if (e.key === 'Escape') {
    hideGotoPopup();
  }
});

// Close popovers when clicking outside of them.
document.addEventListener('click', (e) => {
  for (const { el, trigger } of POPOVERS) {
    if (!el.contains(e.target) && !trigger.contains(e.target)) el.classList.add('hidden');
  }
});

// ---------- Sidebar, splitter, focus mode ----------

if (localStorage.getItem('sidebarCollapsed') === '1') els.sidebar.classList.add('collapsed');
els.sidebarToggle.addEventListener('click', () => toggleSidebar());

function toggleSidebar() {
  const collapsed = els.sidebar.classList.toggle('collapsed');
  localStorage.setItem('sidebarCollapsed', collapsed ? '1' : '0');
  onViewportChanged();
}

function setSplit(ratio) {
  els.leftPanel.style.flex = `0 0 ${(ratio * 100).toFixed(2)}%`;
  localStorage.setItem('splitRatio', String(ratio));
}

setSplit(Number(localStorage.getItem('splitRatio')) || 0.5);

let dragging = false;
els.splitter.addEventListener('mousedown', (e) => {
  dragging = true;
  document.body.classList.add('dragging');
  e.preventDefault();
});
window.addEventListener('mousemove', (e) => {
  if (!dragging) return;
  const rect = els.main.getBoundingClientRect();
  const ratio = Math.min(0.85, Math.max(0.2, (e.clientX - rect.left) / rect.width));
  setSplit(ratio);
});
window.addEventListener('mouseup', () => {
  if (!dragging) return;
  dragging = false;
  document.body.classList.remove('dragging');
  onViewportChanged();
});
els.splitter.addEventListener('dblclick', () => {
  setSplit(0.5);
  onViewportChanged();
});

function toggleFocusMode(force) {
  const on = force === undefined ? !document.body.classList.contains('focus-mode') : force;
  document.body.classList.toggle('focus-mode', on);
  els.focusBtn.classList.toggle('active', on);
  onViewportChanged();
}

els.focusBtn.addEventListener('click', () => toggleFocusMode());

// ---------- Tabs (notes / chat) ----------

function setTab(name) {
  const changed = state.activeTab !== name;
  state.activeTab = name;
  document.querySelectorAll('.panel-tab').forEach(b => b.classList.toggle('active', b.dataset.tab === name));
  const hasBook = Boolean(state.bookId);
  els.notesEmpty.classList.toggle('hidden', hasBook);
  els.notesPanel.classList.toggle('hidden', !hasBook || name !== 'notes');
  els.chatView.classList.toggle('hidden', !hasBook || name !== 'chat');
  // The rebuilds below only matter when a view actually becomes visible;
  // setTab is otherwise called repeatedly for its (cheap) class toggles.
  if (!hasBook || !changed) return;
  if (name === 'chat') renderChatMessages();
  // textareas grown while hidden measure 0, so re-measure when they appear
  if (name === 'notes') els.noteSections.querySelectorAll('textarea').forEach(autoGrow);
}

document.querySelectorAll('.panel-tab').forEach(btn => {
  btn.addEventListener('click', () => setTab(btn.dataset.tab));
});

// ---------- Notes ----------

function getPageNotes() {
  const key = String(state.currentPage);
  if (!state.notes.pages) state.notes.pages = {};
  if (!state.notes.pages[key]) {
    state.notes.pages[key] = { freeform: '', chat: [], highlights: [] };
  }
  const n = state.notes.pages[key];
  if (!Array.isArray(n.chat)) n.chat = [];
  if (!Array.isArray(n.highlights)) n.highlights = [];
  return n;
}

// A page's notes are one markdown string; `### <header>` lines split it into
// the sections the UI renders as separate fields.
function parseSections(text) {
  const lines = (text || '').split('\n');
  const preamble = [];
  const found = [];
  let current = null;
  for (const line of lines) {
    const m = line.match(/^###\s+(.*?)\s*$/);
    if (m) {
      const header = SECTION_ALIASES[m[1]] || m[1];
      current = found.find(s => s.header === header);
      if (!current) {
        current = { header, body: [] };
        found.push(current);
      }
      continue;
    }
    (current ? current.body : preamble).push(line);
  }
  return {
    preamble: preamble.join('\n').trim(),
    sections: found.map(s => ({ header: s.header, body: s.body.join('\n').trim() }))
  };
}

// Canonical sections first (always shown, even empty), then any extra section
// found in the stored text so nothing is ever dropped.
function normalizeSections(parsed) {
  const byHeader = new Map(parsed.sections.map(s => [s.header, s]));
  const out = NOTE_SECTIONS.map(h => byHeader.get(h) || { header: h, body: '' });
  for (const s of parsed.sections) {
    if (!NOTE_SECTIONS.includes(s.header)) out.push(s);
  }
  return out;
}

function serializeSections() {
  const parts = [];
  if (state.preamble) parts.push(state.preamble);
  for (const s of state.sections) {
    parts.push(`### ${s.header}${s.body ? '\n' + s.body : ''}`);
  }
  return parts.join('\n\n') + '\n';
}

function renderNotes() {
  const n = getPageNotes();
  const parsed = parseSections(n.freeform);
  state.preamble = parsed.preamble;
  state.sections = normalizeSections(parsed);
  state.renderedPageKey = String(state.currentPage);
  state.currentPageAnnotated = pageHasContent(n);

  els.sectionNav.innerHTML = '';
  els.noteSections.innerHTML = '';

  state.sections.forEach((sec) => {
    const color = sectionColor(sec.header);

    const chip = dotButton(color, sectionShort(sec.header), { header: sec.header });
    chip.className = 'chip section-chip';
    chip.classList.toggle('filled', Boolean(sec.body.trim()));
    chip.addEventListener('click', () => scrollToSection(sec.header, true));
    els.sectionNav.appendChild(chip);

    const block = document.createElement('div');
    block.className = 'note-block';
    block.dataset.header = sec.header;
    block.style.setProperty('--section-color', color);

    const head = document.createElement('div');
    head.className = 'note-block-header';
    const title = document.createElement('h3');
    title.textContent = sec.header;
    head.appendChild(title);

    const ta = document.createElement('textarea');
    ta.value = sec.body;
    ta.rows = 1;
    ta.placeholder = sectionMeta(sec.header).hint || '';
    ta.addEventListener('input', () => {
      sec.body = ta.value;
      autoGrow(ta);
      chip.classList.toggle('filled', Boolean(ta.value.trim()));
      commitSections();
    });

    block.appendChild(head);
    block.appendChild(ta);
    els.noteSections.appendChild(block);
    autoGrow(ta);
  });

  els.saveStatus.textContent = '';
}

function autoGrow(ta) {
  ta.style.height = 'auto';
  ta.style.height = Math.max(56, ta.scrollHeight) + 'px';
}

function commitSections() {
  getPageNotes().freeform = serializeSections();
  scheduleSave();
  notesChanged();
}

// The ticks only move when a page crosses the empty/non-empty line, so the
// full scan is gated on that flip instead of running on every edit.
function notesChanged() {
  const has = pageHasContent(getPageNotes());
  if (has === state.currentPageAnnotated) return;
  state.currentPageAnnotated = has;
  renderProgressTicks();
}

function scrollToSection(header, focus) {
  setTab('notes');
  const block = els.noteSections.querySelector(`.note-block[data-header="${cssEscape(header)}"]`);
  if (!block) return;
  block.scrollIntoView({ behavior: 'smooth', block: 'center' });
  block.classList.remove('flash');
  // reflow so the animation restarts even on repeated adds to the same section
  void block.offsetWidth;
  block.classList.add('flash');
  if (focus) {
    const ta = block.querySelector('textarea');
    if (ta) ta.focus();
  }
}

function cssEscape(value) {
  return window.CSS && CSS.escape ? CSS.escape(value) : value.replace(/["\\]/g, '\\$&');
}

// Single entry point for "put this text into a note section", shared by the
// selection quick-add and the chat insert actions.
function insertIntoSection(header, text) {
  addToSection(header, text);
  toast(`Added to ${sectionShort(header)}`);
}

// Appends a line to a section. The panel is rebuilt from the model rather than
// patched in place: this only runs on an explicit click, never while typing.
function addToSection(header, text) {
  let sec = state.sections.find(s => s.header === header);
  if (!sec) {
    sec = { header, body: '' };
    state.sections.push(sec);
  }
  sec.body = (sec.body ? sec.body + '\n' : '') + text;
  commitSections();
  renderNotes();
  // scrollToSection switches to the notes tab, which also re-measures the
  // textareas that renderNotes just sized while the panel was hidden
  scrollToSection(header, false);
}

function scheduleSave() {
  if (!state.bookId) return;
  els.saveStatus.textContent = 'Saving…';
  clearTimeout(state.saveTimer);
  state.saveTimer = setTimeout(saveNotes, 800);
}

// Pages that were merely visited hold no content; they are dropped on save so
// the notes file only grows with actual annotations.
function nonEmptyPages() {
  const out = {};
  for (const [key, page] of Object.entries(state.notes.pages || {})) {
    if (pageHasContent(page)) out[key] = page;
  }
  return out;
}

async function saveNotes() {
  if (!state.bookId) return;
  try {
    await api(`/api/books/${state.bookId}/notes`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pages: nonEmptyPages(), lastPage: state.notes.lastPage })
    });
    els.saveStatus.textContent = 'Saved ✓';
  } catch (err) {
    els.saveStatus.textContent = 'Save error';
  }
}

// ---------- Text selection → quick add to notes ----------
// EPUB content renders inside an iframe (a separate document), so it can't be
// observed via document.getSelection() on the parent page. epub.js forwards
// selection changes from inside the iframe through rendition.on('selected', ...).

function handleEpubSelection(cfiRange, contents) {
  const sel = contents.window.getSelection();
  const text = sel ? sel.toString().trim() : '';
  if (!text) {
    hideSelectionPopup();
    return;
  }
  state.pendingSelectionText = text;
  state.pendingSelectionCfi = cfiRange;
  state.pendingSelectionWindow = contents.window;

  const range = sel.getRangeAt(0);
  const rect = range.getBoundingClientRect();
  const iframe = contents.document.defaultView.frameElement;
  const iframeRect = iframe ? iframe.getBoundingClientRect() : { left: 0, top: 0 };
  const panelRect = els.leftPanel.getBoundingClientRect();

  const left = iframeRect.left - panelRect.left + rect.left + rect.width / 2;
  els.selectionPopup.style.left = Math.max(8, left - 150) + 'px';
  els.selectionPopup.style.top = (iframeRect.top - panelRect.top + rect.top - 44) + 'px';
  els.selectionPopup.classList.remove('hidden');
}

function hideSelectionPopup() {
  els.selectionPopup.classList.add('hidden');
  state.pendingSelectionText = null;
  state.pendingSelectionCfi = null;
  state.pendingSelectionWindow = null;
}

// Built from NOTE_SECTIONS/SECTION_META so the buttons, their labels, their
// dot colors and their target sections cannot drift apart.
function buildSelectionPopup() {
  for (const header of sectionsWith('quickAdd')) {
    const btn = dotButton(sectionColor(header), SECTION_META[header].quickAdd, { header });
    els.selectionPopup.appendChild(btn);
  }
}

els.selectionPopup.addEventListener('click', (e) => {
  const btn = e.target.closest('button');
  if (!btn) return;
  const text = state.pendingSelectionText;
  const cfi = state.pendingSelectionCfi;
  if (!text) return;
  const header = btn.dataset.header;
  const format = sectionMeta(header).format;
  insertIntoSection(header, format ? format(text) : text);
  if (cfi) addHighlight(cfi, text, header);
  state.pendingSelectionWindow?.getSelection()?.removeAllRanges();
  hideSelectionPopup();
});

// ---------- Highlights in the book ----------

function highlightStyles(header) {
  const color = sectionColor(header);
  return isDark()
    ? { fill: color, 'fill-opacity': '0.38', 'mix-blend-mode': 'screen' }
    : { fill: color, 'fill-opacity': '0.28', 'mix-blend-mode': 'multiply' };
}

function eachHighlight(cb) {
  for (const [key, page] of Object.entries(state.notes.pages || {})) {
    for (const h of (page.highlights || [])) cb(h, key, page);
  }
}

function attachHighlight(h) {
  if (!state.epubRendition || !h.cfi) return;
  try {
    state.epubRendition.annotations.highlight(
      h.cfi,
      { section: h.section },
      () => showHighlightPopup(h),
      'bs-hl',
      highlightStyles(h.section)
    );
  } catch {
    // invalid or stale CFI: skip this highlight
  }
}

function detachHighlight(h) {
  if (!state.epubRendition || !h.cfi) return;
  try {
    state.epubRendition.annotations.remove(h.cfi, 'highlight');
  } catch {
    // already gone
  }
}

function applyHighlights() {
  eachHighlight(h => attachHighlight(h));
}

// Highlight colors depend on the theme, so they are re-attached on theme change.
function refreshHighlights() {
  if (!state.epubRendition) return;
  eachHighlight(h => detachHighlight(h));
  eachHighlight(h => attachHighlight(h));
}

function addHighlight(cfi, text, section) {
  const page = getPageNotes();
  if (page.highlights.some(h => h.cfi === cfi && h.section === section)) return;
  const h = { cfi, text: text.slice(0, 300), section };
  page.highlights.push(h);
  attachHighlight(h);
  scheduleSave();
  notesChanged();
}

function showHighlightPopup(h) {
  state.activeHighlight = h;
  els.highlightPopup.querySelector('.hl-text').textContent = h.text;
  els.highlightPopup.classList.remove('hidden');
}

function hideHighlightPopup() {
  els.highlightPopup.classList.add('hidden');
  state.activeHighlight = null;
}

els.highlightPopup.addEventListener('click', (e) => {
  const btn = e.target.closest('button');
  const h = state.activeHighlight;
  if (!btn || !h) return;
  if (btn.dataset.act === 'goto') {
    scrollToSection(h.section, false);
  } else if (btn.dataset.act === 'remove') {
    detachHighlight(h);
    for (const page of Object.values(state.notes.pages || {})) {
      if (!page.highlights) continue;
      const i = page.highlights.indexOf(h);
      if (i !== -1) page.highlights.splice(i, 1);
    }
    scheduleSave();
    notesChanged();
    toast('Highlight removed');
  }
  hideHighlightPopup();
});

// ---------- Keyboard shortcuts ----------
// Registered both on the parent document (sidebar, notes panel, modal…) and via
// rendition.on('keydown', ...) above, which forwards key events from inside the
// EPUB iframe — a plain document listener alone would miss those.

function handleKeydown(e) {
  if (!els.settingsModal.classList.contains('hidden')) return;

  const tag = document.activeElement && document.activeElement.tagName;
  const typing = tag === 'TEXTAREA' || tag === 'INPUT';

  if (e.key === 'Escape') {
    if (anyPopoverOpen() || !els.highlightPopup.classList.contains('hidden')
      || !els.selectionPopup.classList.contains('hidden')) {
      hideOverlays();
    } else if (document.body.classList.contains('focus-mode')) {
      toggleFocusMode(false);
    } else if (typing) {
      document.activeElement.blur();
    }
    return;
  }

  if (typing) return;

  switch (e.key) {
    case 'ArrowLeft':
      e.preventDefault();
      if (state.epubRendition) state.epubRendition.prev();
      break;
    case 'ArrowRight':
      e.preventDefault();
      if (state.epubRendition) state.epubRendition.next();
      break;
    case 'g':
      e.preventDefault();
      showGotoPopup();
      break;
    case 'n':
      e.preventDefault();
      if (state.bookId) {
        toggleFocusMode(false);
        setTab('notes');
        const ta = els.noteSections.querySelector('textarea');
        if (ta) ta.focus();
      }
      break;
    case 'c':
      e.preventDefault();
      if (state.bookId) {
        toggleFocusMode(false);
        setTab('chat');
        els.chatInput.focus();
      }
      break;
    case 'a':
      e.preventDefault();
      togglePopover(els.readingPopover);
      break;
    case 'f':
      e.preventDefault();
      toggleFocusMode();
      break;
    case 's':
      e.preventDefault();
      toggleSidebar();
      break;
    case '?':
      e.preventDefault();
      togglePopover(els.shortcutsPopover);
      break;
  }
}

document.addEventListener('keydown', handleKeydown);

async function getCurrentPageText() {
  if (!state.epubBook || !state.epubBook.locations) return '';
  const startCfi = pageCfi(state.currentPage);
  if (!startCfi) return '';
  const endCfi = pageCfi(state.currentPage + 1);
  try {
    const startRange = state.epubBook.getRange(startCfi);
    if (!startRange) return '';
    let range = startRange;
    if (endCfi) {
      try {
        const endRange = state.epubBook.getRange(endCfi);
        if (endRange && endRange.endContainer) {
          range = startRange.cloneRange();
          range.setEnd(endRange.endContainer, endRange.endOffset);
        }
      } catch {
        // same section: keep the start range
      }
    }
    return range.toString() || '';
  } catch {
    return '';
  }
}

// ---------- Minimal markdown rendering (AI replies) ----------
// Builds DOM nodes instead of assigning innerHTML: the text comes from an
// external provider and must never be injected as markup.

function renderInline(parent, text) {
  const pattern = /(\*\*[^*]+\*\*|__[^_]+__|\*[^*]+\*|`[^`]+`)/g;
  let last = 0;
  let match;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > last) parent.appendChild(document.createTextNode(text.slice(last, match.index)));
    const token = match[0];
    let el;
    if (token.startsWith('**') || token.startsWith('__')) {
      el = document.createElement('strong');
      el.textContent = token.slice(2, -2);
    } else if (token.startsWith('`')) {
      el = document.createElement('code');
      el.textContent = token.slice(1, -1);
    } else {
      el = document.createElement('em');
      el.textContent = token.slice(1, -1);
    }
    parent.appendChild(el);
    last = match.index + token.length;
  }
  if (last < text.length) parent.appendChild(document.createTextNode(text.slice(last)));
}

function renderMarkdown(container, text) {
  container.innerHTML = '';
  const lines = String(text).split('\n');
  let list = null;
  let code = null;
  let paragraph = null;

  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      paragraph = null;
      list = null;
      if (code) {
        code = null;
      } else {
        code = document.createElement('pre');
        container.appendChild(code);
      }
      continue;
    }
    if (code) {
      code.textContent += (code.textContent ? '\n' : '') + line;
      continue;
    }
    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      paragraph = null;
      list = null;
      const el = document.createElement('div');
      el.className = 'md-heading';
      renderInline(el, heading[2]);
      container.appendChild(el);
      continue;
    }
    const bullet = line.match(/^\s*[-*+]\s+(.*)$/);
    const numbered = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (bullet || numbered) {
      paragraph = null;
      if (!list) {
        list = document.createElement('ul');
        container.appendChild(list);
      }
      const li = document.createElement('li');
      renderInline(li, (bullet || numbered)[1]);
      list.appendChild(li);
      continue;
    }
    if (!line.trim()) {
      paragraph = null;
      list = null;
      continue;
    }
    list = null;
    if (!paragraph) {
      paragraph = document.createElement('p');
      container.appendChild(paragraph);
    } else {
      paragraph.appendChild(document.createTextNode(' '));
    }
    renderInline(paragraph, line);
  }
}

// ---------- AI chat (per-page conversation, history persisted with the notes) ----------

function getPageChat() {
  return getPageNotes().chat;
}

function renderChatMessages() {
  const chat = state.bookId ? getPageChat() : [];
  els.chatMessages.innerHTML = '';
  if (!chat.length) {
    const empty = document.createElement('div');
    empty.className = 'chat-empty';
    empty.textContent = state.bookId ? 'Ask a question about this page.' : 'Open a book to chat with the AI.';
    els.chatMessages.appendChild(empty);
  } else {
    for (const msg of chat) {
      const isUser = msg.role === 'user';
      const wrap = document.createElement('div');
      wrap.className = 'chat-row chat-row-' + (isUser ? 'user' : 'assistant');

      const bubble = document.createElement('div');
      bubble.className = 'chat-msg chat-msg-' + (isUser ? 'user' : 'assistant');
      if (isUser) {
        bubble.textContent = msg.content;
      } else {
        renderMarkdown(bubble, msg.content);
      }
      wrap.appendChild(bubble);

      if (!isUser) {
        const actions = document.createElement('div');
        actions.className = 'chat-actions';
        for (const header of sectionsWith('chatInsert')) {
          const btn = dotButton(sectionColor(header), '→ ' + sectionShort(header));
          btn.title = `Insert this answer into ${header}`;
          btn.addEventListener('click', () => insertIntoSection(header, msg.content));
          actions.appendChild(btn);
        }
        const copy = document.createElement('button');
        copy.textContent = 'Copy';
        copy.addEventListener('click', async () => {
          try {
            await navigator.clipboard.writeText(msg.content);
            toast('Copied');
          } catch {
            toast('Copy failed');
          }
        });
        actions.appendChild(copy);
        wrap.appendChild(actions);
      }
      els.chatMessages.appendChild(wrap);
    }
  }
  els.chatMessages.scrollTop = els.chatMessages.scrollHeight;
}

async function sendChatMessage() {
  const text = els.chatInput.value.trim();
  if (!text || !state.bookId || state.chatPending) return;

  const chat = getPageChat();
  chat.push({ role: 'user', content: text });
  if (chat.length > CHAT_HISTORY_LIMIT) chat.splice(0, chat.length - CHAT_HISTORY_LIMIT);
  els.chatInput.value = '';
  renderChatMessages();
  scheduleSave();
  notesChanged();

  state.chatPending = true;
  els.chatSendBtn.disabled = true;
  const pending = document.createElement('div');
  pending.className = 'chat-row chat-row-assistant';
  pending.innerHTML = '<div class="chat-msg chat-msg-assistant chat-msg-pending">…</div>';
  els.chatMessages.appendChild(pending);
  els.chatMessages.scrollTop = els.chatMessages.scrollHeight;

  try {
    const chapterText = await getCurrentPageText();
    const result = await api('/api/ai/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chapterTitle: `Page ${globalPageNumber()}`,
        chapterText,
        messages: chat.map(m => ({ role: m.role, content: m.content }))
      })
    });
    chat.push({ role: 'assistant', content: result.reply || '(empty response)' });
  } catch (err) {
    chat.push({ role: 'assistant', content: `Error: ${err.message}` });
  } finally {
    state.chatPending = false;
    els.chatSendBtn.disabled = false;
    renderChatMessages();
    scheduleSave();
  }
}

els.chatSendBtn.addEventListener('click', sendChatMessage);

els.chatInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    sendChatMessage();
  }
});

// ---------- Settings ----------

els.sidebarSettingsBtn.addEventListener('click', async () => {
  const cfg = await api('/api/config');
  els.cfgBaseUrl.value = cfg.baseUrl || '';
  els.cfgApiKey.value = '';
  els.cfgApiKey.placeholder = cfg.apiKeySet ? '(key saved)' : 'sk-...';
  els.cfgModel.value = cfg.model || '';
  els.cfgStatus.textContent = '';
  els.settingsModal.classList.remove('hidden');
});

els.cfgCancel.addEventListener('click', () => {
  els.settingsModal.classList.add('hidden');
});

els.cfgSave.addEventListener('click', async () => {
  await api('/api/config', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      baseUrl: els.cfgBaseUrl.value.trim(),
      apiKey: els.cfgApiKey.value.trim(),
      model: els.cfgModel.value.trim()
    })
  });
  els.cfgStatus.textContent = 'Configuration saved ✓';
  setTimeout(() => els.settingsModal.classList.add('hidden'), 800);
});

window.addEventListener('error', (e) => {
  // Benign browser quirk: ResizeObserver callbacks that trigger layout changes
  // can report this; it doesn't affect functionality.
  if (e.message && e.message.includes('ResizeObserver')) return;
  console.error('Runtime error:', e.message);
});

loadReadingSettings();
syncReadingControls();
applyColumnWidth();
buildSelectionPopup();
loadBookList();
