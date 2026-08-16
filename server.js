import express from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = process.env.PORT || 3000;

const DATA_DIR = path.join(__dirname, 'data');
const BOOKS_DIR = path.join(DATA_DIR, 'books');
const NOTES_DIR = path.join(DATA_DIR, 'notes');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');

for (const dir of [DATA_DIR, BOOKS_DIR, NOTES_DIR]) {
  fs.mkdirSync(dir, { recursive: true });
}

app.use(express.json({ limit: '10mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const upload = multer({
  storage: multer.diskStorage({
    destination: BOOKS_DIR,
    filename: (req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase();
      cb(null, crypto.randomUUID() + ext);
    }
  }),
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (ext === '.epub') cb(null, true);
    else cb(new Error('Only EPUB files are allowed'));
  },
  limits: { fileSize: 200 * 1024 * 1024 }
});

function readJSON(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJSON(file, data) {
  fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
}

function bookNotesFile(bookId) {
  return path.join(NOTES_DIR, `${bookId}.json`);
}

function requireValidId(req, res, next) {
  if (!/^[A-Za-z0-9_-]+$/.test(req.params.id)) {
    return res.status(400).json({ error: 'Invalid book id' });
  }
  next();
}

app.post('/api/books', upload.single('book'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
  const book = {
    id: path.basename(req.file.filename, path.extname(req.file.filename)),
    title: req.body.title || path.basename(req.file.originalname, path.extname(req.file.originalname)),
    filename: req.file.filename,
    uploadedAt: new Date().toISOString()
  };
  writeJSON(bookNotesFile(book.id), { bookId: book.id, title: book.title, chapters: {} });
  res.json(book);
});

app.get('/api/books', (req, res) => {
  const books = fs.readdirSync(BOOKS_DIR)
    .filter(f => path.extname(f).toLowerCase() === '.epub')
    .map(f => {
      const id = path.basename(f, path.extname(f));
      const notes = readJSON(bookNotesFile(id), null);
      return {
        id,
        title: (notes && notes.title) || id,
        filename: f
      };
    })
    .sort((a, b) => a.title.localeCompare(b.title, 'en', { sensitivity: 'base' }));
  res.json(books);
});

// The .epub suffix is required (not cosmetic): epub.js infers whether a URL
// points to an archived .epub file or an unpacked-book directory purely from
// the URL's file extension, and misdetects it without this.
app.get('/api/books/:id/file.epub', requireValidId, (req, res) => {
  const id = req.params.id;
  const file = fs.readdirSync(BOOKS_DIR).find(f => path.basename(f, path.extname(f)) === id);
  if (!file) return res.status(404).json({ error: 'Book not found' });
  res.sendFile(path.join(BOOKS_DIR, file));
});

app.delete('/api/books/:id', requireValidId, (req, res) => {
  const id = req.params.id;
  const bookFile = fs.readdirSync(BOOKS_DIR).find(f => path.basename(f, path.extname(f)) === id);
  if (bookFile) fs.rmSync(path.join(BOOKS_DIR, bookFile), { force: true });
  fs.rmSync(bookNotesFile(id), { force: true });
  res.json({ ok: true });
});

app.get('/api/books/:id/notes', requireValidId, (req, res) => {
  const notes = readJSON(bookNotesFile(req.params.id), { bookId: req.params.id, chapters: {} });
  res.json(notes);
});

app.put('/api/books/:id/notes', requireValidId, (req, res) => {
  const file = bookNotesFile(req.params.id);
  const existing = readJSON(file, { bookId: req.params.id, chapters: {} });
  const updated = { ...existing, ...req.body, bookId: req.params.id };
  writeJSON(file, updated);
  res.json(updated);
});

app.get('/api/config', (req, res) => {
  const config = readJSON(CONFIG_FILE, {});
  const safe = { ...config };
  if (safe.apiKey) safe.apiKeySet = true;
  delete safe.apiKey;
  res.json(safe);
});

app.put('/api/config', (req, res) => {
  const existing = readJSON(CONFIG_FILE, {});
  const incoming = req.body || {};
  const updated = { ...existing };
  if (incoming.baseUrl !== undefined) updated.baseUrl = incoming.baseUrl;
  if (incoming.model !== undefined) updated.model = incoming.model;
  if (incoming.apiKey !== undefined && incoming.apiKey !== '') updated.apiKey = incoming.apiKey;
  writeJSON(CONFIG_FILE, updated);
  res.json({ ok: true });
});

function requireAiConfig(req, res) {
  const config = readJSON(CONFIG_FILE, {});
  if (!config.baseUrl || !config.apiKey || !config.model) {
    res.status(400).json({ error: 'AI provider not configured. Set baseUrl, apiKey and model in settings.' });
    return null;
  }
  return config;
}

// Shared OpenAI-compatible chat/completions call, used by /api/ai/chat
// (multi-turn Q&A).
async function callAiProvider(config, messages, temperature = 0.3) {
  const baseUrl = config.baseUrl.replace(/\/$/, '');
  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${config.apiKey}`
    },
    body: JSON.stringify({ model: config.model, messages, temperature })
  });
  if (!response.ok) {
    const errText = await response.text();
    const err = new Error(`AI provider error (${response.status}): ${errText.slice(0, 300)}`);
    err.status = 502;
    throw err;
  }
  const data = await response.json();
  return data.choices?.[0]?.message?.content || '';
}

function handleAiError(res, err) {
  const status = err.status || 500;
  const message = err.status ? err.message : `Failed to reach AI provider: ${err.message}`;
  res.status(status).json({ error: message });
}

app.post('/api/ai/chat', async (req, res) => {
  const config = requireAiConfig(req, res);
  if (!config) return;
  const { chapterText, chapterTitle, messages } = req.body || {};
  if (!Array.isArray(messages) || messages.length === 0) {
    return res.status(400).json({ error: 'No messages provided' });
  }
  const truncated = (chapterText || '').slice(0, 12000);
  const systemPrompt = `You are a study assistant that helps understand a book, page by page. Answer in English, concisely and precisely, based on the page text provided below. If the question goes beyond this text, say so clearly rather than inventing.${chapterTitle ? ` Current page: "${chapterTitle}".` : ''}

PAGE TEXT:
${truncated}`;
  // Bound the history sent to the model (not the client-side storage) to
  // limit request size; the client keeps the full history.
  const recent = messages
    .filter(m => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
    .slice(-20);
  const chatMessages = [{ role: 'system', content: systemPrompt }, ...recent];

  try {
    const content = await callAiProvider(config, chatMessages, 0.4);
    res.json({ reply: content });
  } catch (err) {
    handleAiError(res, err);
  }
});

// Catch-all error handler: turns multer/route errors (e.g. rejected file type,
// oversized upload) into JSON instead of Express's default HTML error page,
// which the frontend can't parse.
app.use((err, req, res, next) => {
  const status = err.status || err.statusCode || 400;
  res.status(status).json({ error: err.message || 'Server error' });
});

app.listen(PORT, () => {
  console.log(`Book study app running at http://localhost:${PORT}`);
});
