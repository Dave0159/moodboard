'use strict';

const crypto = require('crypto');
const fs = require('fs/promises');
const path = require('path');
const express = require('express');
const multer = require('multer');
const sharp = require('sharp');
const ColorThief = require('colorthief');
const { ZipArchive } = require('archiver');
const { pool } = require('../config/db');
const { UPLOAD_DIR, filePath, localFilename, removeFiles } = require('../services/uploads');

const router = express.Router();

const ITEM_TYPES = new Set(['image', 'font', 'palette']);
const SHARE_MODES = new Set(['view', 'edit']);
const HEX_RE = /^#[0-9A-Fa-f]{6}$/;
const TOKEN_RE = /^[a-f0-9]{32}$/;

const BOARD_RATE_LIMIT = Number(process.env.BOARD_RATE_LIMIT) || 10;
const BOARD_RATE_WINDOW_MS = Number(process.env.BOARD_RATE_WINDOW_MS) || 10 * 60 * 1000;
const MAX_ITEMS_PER_BOARD = Number(process.env.MAX_ITEMS_PER_BOARD) || 200;

const MAX_UPLOAD_BYTES = Number(process.env.UPLOAD_MAX_BYTES) || 5 * 1024 * 1024;
const MAX_UPLOAD_MB = Math.round(MAX_UPLOAD_BYTES / (1024 * 1024));
const MAX_UPLOADS_PER_BOARD = Number(process.env.MAX_UPLOADS_PER_BOARD) || 100;
const UPLOAD_RATE_LIMIT = Number(process.env.UPLOAD_RATE_LIMIT) || 20;
const UPLOAD_RATE_WINDOW_MS = Number(process.env.UPLOAD_RATE_WINDOW_MS) || 10 * 60 * 1000;
const PALETTE_COLORS = 6;
// Sisi terpanjang thumbnail. Gambar besar dikecilkan dulu supaya kanvas ringan.
const THUMB_MAX_PX = Number(process.env.UPLOAD_THUMB_MAX_PX) || 1024;
// Batas piksel gambar yang mau dibaca, supaya file kecil tapi raksasa tidak
// menghabiskan memori server.
const MAX_INPUT_PIXELS = 50_000_000;

// Tipe gambar yang diterima. Ekstensi file diambil dari daftar ini, bukan dari
// nama file kiriman, supaya nama file di server tidak bisa dikendalikan.
const IMAGE_TYPES = new Map([
  ['image/png', '.png'],
  ['image/jpeg', '.jpg'],
  ['image/webp', '.webp'],
  ['image/gif', '.gif'],
  ['image/avif', '.avif'],
]);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 },
  fileFilter(req, file, cb) {
    if (!IMAGE_TYPES.has(file.mimetype)) {
      const err = new Error('File harus berupa gambar PNG, JPG, WebP, GIF, atau AVIF.');
      err.status = 415;
      return cb(err);
    }
    cb(null, true);
  },
});

const receiveImage = upload.single('image');

// Penghitung sederhana di memori: satu entri per alamat IP. Hilang saat
// server restart, jadi ini hanya pengaman pertama, bukan kuota permanen.
function createRateLimiter(limit, windowMs) {
  const hits = new Map();

  function prune(now) {
    if (hits.size < 5000) return;
    for (const [ip, entry] of hits) {
      if (now >= entry.resetAt) hits.delete(ip);
    }
  }

  return function check(ip) {
    const now = Date.now();
    prune(now);

    const entry = hits.get(ip);
    if (!entry || now >= entry.resetAt) {
      hits.set(ip, { count: 1, resetAt: now + windowMs });
      return { allowed: true };
    }

    if (entry.count >= limit) {
      return { allowed: false, retryAfter: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)) };
    }

    entry.count += 1;
    return { allowed: true };
  };
}

const checkBoardRate = createRateLimiter(BOARD_RATE_LIMIT, BOARD_RATE_WINDOW_MS);
const checkUploadRate = createRateLimiter(UPLOAD_RATE_LIMIT, UPLOAD_RATE_WINDOW_MS);

// Kunci per board supaya dua unggahan bersamaan tidak bisa melewati kuota file.
const boardUploadChains = new Map();

async function withBoardUploadLock(token, task) {
  const previous = boardUploadChains.get(token) || Promise.resolve();
  const run = previous.then(task, task);
  const tail = run.then(() => {}, () => {});

  boardUploadChains.set(token, tail);
  tail.then(() => {
    if (boardUploadChains.get(token) === tail) boardUploadChains.delete(token);
  });

  return run;
}

function newShareToken() {
  return crypto.randomBytes(16).toString('hex');
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function readPosition(body, key) {
  const value = body[key];
  if (value === undefined || value === null) return { value: 0 };
  if (!isFiniteNumber(value)) return { error: `${key} harus berupa angka` };
  return { value };
}

function readSize(body, key) {
  const value = body[key];
  if (value === undefined || value === null) return { value: 0 };
  if (!isFiniteNumber(value)) return { error: `${key} harus berupa angka` };
  if (value < 0) return { error: `${key} tidak boleh negatif` };
  return { value };
}

function readTitle(value) {
  if (value === undefined || value === null) return 'Board Tanpa Judul';
  if (typeof value !== 'string') return null;
  const title = value.trim();
  if (title.length === 0) return 'Board Tanpa Judul';
  if (title.length > 255) return null;
  return title;
}

function validateItem(body) {
  const errors = [];

  if (!ITEM_TYPES.has(body.type)) {
    errors.push('type harus salah satu dari: image, font, palette');
    return { errors };
  }
  if (body.type === 'palette') {
    errors.push('palet tidak disimpan sebagai item sendiri; kirim warna lewat item gambar (colors)');
    return { errors };
  }

  const posX = readPosition(body, 'pos_x');
  const posY = readPosition(body, 'pos_y');
  const width = readSize(body, 'width');
  const height = readSize(body, 'height');
  for (const result of [posX, posY, width, height]) {
    if (result.error) errors.push(result.error);
  }

  const item = {
    type: body.type,
    pos_x: posX.value,
    pos_y: posY.value,
    width: width.value,
    height: height.value,
    image_url: null,
  };

  if (body.type === 'image') {
    if (typeof body.image_url !== 'string' || body.image_url.trim() === '') {
      errors.push('image_url wajib diisi untuk item gambar');
    } else if (body.image_url.length > 2048) {
      errors.push('image_url terlalu panjang');
    } else {
      item.image_url = body.image_url.trim();
    }
  }

  if (body.type === 'font') {
    if (typeof body.font_name !== 'string' || body.font_name.trim() === '') {
      errors.push('font_name wajib diisi untuk item font');
    } else if (body.font_name.length > 255) {
      errors.push('font_name terlalu panjang');
    }
  }

  const colors = body.colors === undefined ? [] : body.colors;
  if (!Array.isArray(colors)) {
    errors.push('colors harus berupa array kode hex');
  } else if (colors.length > 20) {
    errors.push('colors maksimal 20 warna');
  } else {
    colors.forEach((color, index) => {
      if (typeof color !== 'string' || !HEX_RE.test(color)) {
        errors.push(`colors[${index}] harus berupa kode hex seperti #FF8800`);
      }
    });
  }

  return { errors, item, colors: Array.isArray(colors) ? colors : [] };
}

// Ambil sampai PALETTE_COLORS warna dominan dari isi file gambar.
async function extractPalette(buffer) {
  const colors = await ColorThief.getPalette(buffer, { colorCount: PALETTE_COLORS, quality: 5 });
  if (!Array.isArray(colors)) return [];
  return colors.map((color) => color.hex().toUpperCase());
}

// Kecilkan gambar ke sisi terpanjang THUMB_MAX_PX. Gambar kecil tidak
// diperbesar. Hasilnya PNG bila gambar punya transparansi, JPEG bila tidak.
async function makeThumbnail(buffer) {
  const source = () => sharp(buffer, { limitInputPixels: MAX_INPUT_PIXELS }).rotate();
  const meta = await source().metadata();

  const resized = source().resize({
    width: THUMB_MAX_PX,
    height: THUMB_MAX_PX,
    fit: 'inside',
    withoutEnlargement: true,
  });

  const format = meta.hasAlpha ? 'png' : 'jpeg';
  const { data, info } = await resized
    .toFormat(format, format === 'jpeg' ? { quality: 82, mozjpeg: true } : { compressionLevel: 9 })
    .toBuffer({ resolveWithObject: true });

  return {
    data,
    format,
    originalWidth: meta.width || 0,
    originalHeight: meta.height || 0,
    width: info.width,
    height: info.height,
  };
}

async function saveUpload(req, res) {
  const { token } = req.params;
  if (!TOKEN_RE.test(token)) {
    return res.status(404).json({ error: 'Board tidak ditemukan' });
  }

  const rate = checkUploadRate(req.ip || 'tanpa-ip');
  if (!rate.allowed) {
    res.set('Retry-After', String(rate.retryAfter));
    return res.status(429).json({
      error: `Terlalu banyak unggahan dari alamat ini. Coba lagi dalam ${rate.retryAfter} detik.`,
    });
  }

  const boardResult = await pool.query(
    'SELECT id, share_mode FROM boards WHERE share_token = $1',
    [token]
  );
  if (boardResult.rowCount === 0) {
    return res.status(404).json({ error: 'Board tidak ditemukan' });
  }
  if (boardResult.rows[0].share_mode !== 'edit') {
    return res.status(403).json({ error: 'Board ini hanya bisa dilihat' });
  }

  if (!req.file) {
    return res.status(400).json({ error: 'Pilih file gambar di field "image".' });
  }

  // Tolak file yang bukan gambar, walaupun tipe MIME-nya mengaku gambar.
  let thumb = null;
  try {
    thumb = await makeThumbnail(req.file.buffer);
  } catch (err) {
    return res.status(400).json({ error: 'File gambar tidak bisa dibaca. Coba file lain.' });
  }

  let palette = [];
  try {
    // Palet diambil dari thumbnail: warnanya sama, tetapi jauh lebih cepat.
    palette = await extractPalette(thumb.data);
  } catch (err) {
    // Gambar tetap disimpan walau palet gagal diambil.
    console.error('Ekstraksi palet gagal:', err.message);
  }

  const ext = thumb.format === 'png' ? '.png' : '.jpg';
  const filename = `${crypto.randomBytes(16).toString('hex')}${ext}`;
  await fs.mkdir(UPLOAD_DIR, { recursive: true });

  // Cek kuota, catat file, lalu tulis file di dalam kunci board. Catatan dibuat
  // dulu supaya pembersih tidak pernah mengira file yang sedang ditulis itu yatim.
  const saved = await withBoardUploadLock(token, async () => {
    const total = await pool.query(
      'SELECT count(*)::int AS total FROM board_uploads WHERE board_id = $1',
      [boardResult.rows[0].id]
    );
    if (total.rows[0].total >= MAX_UPLOADS_PER_BOARD) return false;

    await pool.query(
      'INSERT INTO board_uploads (board_id, filename) VALUES ($1, $2)',
      [boardResult.rows[0].id, filename]
    );

    try {
      await fs.writeFile(path.join(UPLOAD_DIR, filename), thumb.data);
    } catch (err) {
      await pool.query('DELETE FROM board_uploads WHERE filename = $1', [filename]);
      throw err;
    }

    return true;
  });

  if (!saved) {
    return res.status(429).json({
      error: `Board ini sudah mencapai batas ${MAX_UPLOADS_PER_BOARD} gambar. Hapus gambar lama dengan tombol Hapus di kanvas, atau pakai board baru.`,
    });
  }

  res.status(201).json({
    image_url: `/uploads/${filename}`,
    palette,
    width: thumb.originalWidth,
    height: thumb.originalHeight,
    thumbnail_width: thumb.width,
    thumbnail_height: thumb.height,
  });
}

async function loadBoardByToken(token) {
  const boardResult = await pool.query(
    'SELECT id, title, share_token, share_mode, created_at FROM boards WHERE share_token = $1',
    [token]
  );
  if (boardResult.rowCount === 0) return null;

  const board = boardResult.rows[0];

  const itemResult = await pool.query(
    'SELECT id, board_id, type, image_url, pos_x, pos_y, width, height, created_at FROM board_items WHERE board_id = $1 ORDER BY id',
    [board.id]
  );

  const paletteResult = await pool.query(
    `SELECT cp.board_item_id, cp.hex_color, cp.order_index
       FROM color_palettes cp
       JOIN board_items bi ON bi.id = cp.board_item_id
      WHERE bi.board_id = $1
      ORDER BY cp.board_item_id, cp.order_index`,
    [board.id]
  );

  const fontResult = await pool.query(
    `SELECT id, board_item_id, font_name, font_source_url, sample_text
       FROM fonts
      WHERE board_id = $1`,
    [board.id]
  );

  const palettesByItem = new Map();
  for (const row of paletteResult.rows) {
    if (!palettesByItem.has(row.board_item_id)) palettesByItem.set(row.board_item_id, []);
    palettesByItem.get(row.board_item_id).push({
      hex_color: row.hex_color,
      order_index: row.order_index,
    });
  }

  const fontsByItem = new Map();
  for (const row of fontResult.rows) {
    if (row.board_item_id === null) continue;
    fontsByItem.set(row.board_item_id, {
      id: row.id,
      font_name: row.font_name,
      font_source_url: row.font_source_url,
      sample_text: row.sample_text,
    });
  }

  const items = itemResult.rows.map((item) => {
    const out = { ...item };
    if (item.type === 'image') out.palette = palettesByItem.get(item.id) || [];
    if (item.type === 'font') out.font = fontsByItem.get(item.id) || null;
    return out;
  });

  return { board, items };
}

// POST /api/boards — buat board baru tanpa login
router.post('/', async (req, res, next) => {
  try {
    const rate = checkBoardRate(req.ip || 'tanpa-ip');
    if (!rate.allowed) {
      res.set('Retry-After', String(rate.retryAfter));
      return res.status(429).json({
        error: `Terlalu banyak board baru dari alamat ini. Coba lagi dalam ${rate.retryAfter} detik.`,
      });
    }

    const body = req.body || {};
    const title = readTitle(body.title);
    if (title === null) {
      return res.status(400).json({ error: 'title harus berupa teks maksimal 255 karakter' });
    }

    const shareMode = body.share_mode === undefined ? 'edit' : body.share_mode;
    if (!SHARE_MODES.has(shareMode)) {
      return res.status(400).json({ error: 'share_mode harus "view" atau "edit"' });
    }

    const { rows } = await pool.query(
      `INSERT INTO boards (title, share_token, share_mode)
       VALUES ($1, $2, $3)
       RETURNING id, title, share_token, share_mode, created_at`,
      [title, newShareToken(), shareMode]
    );

    res.status(201).json({ board: rows[0] });
  } catch (err) {
    next(err);
  }
});

// GET /api/boards/:token — ambil board lewat share token, tanpa login
router.get('/:token', async (req, res, next) => {
  try {
    const { token } = req.params;
    if (!TOKEN_RE.test(token)) {
      return res.status(404).json({ error: 'Board tidak ditemukan' });
    }

    const found = await loadBoardByToken(token);
    if (!found) {
      return res.status(404).json({ error: 'Board tidak ditemukan' });
    }

    res.json(found);
  } catch (err) {
    next(err);
  }
});

// PATCH /api/boards/:token — ubah judul atau mode share
router.patch('/:token', async (req, res, next) => {
  try {
    const { token } = req.params;
    if (!TOKEN_RE.test(token)) {
      return res.status(404).json({ error: 'Board tidak ditemukan' });
    }

    const found = await pool.query('SELECT share_mode FROM boards WHERE share_token = $1', [token]);
    if (found.rowCount === 0) {
      return res.status(404).json({ error: 'Board tidak ditemukan' });
    }
    // Tautan mode lihat tidak boleh membuka mode edit lewat PATCH.
    if (found.rows[0].share_mode !== 'edit') {
      return res.status(403).json({ error: 'Board ini hanya bisa dilihat' });
    }

    const body = req.body || {};
    const sets = [];
    const values = [];

    if (body.title !== undefined) {
      const title = typeof body.title === 'string' ? body.title.trim() : '';
      if (title.length === 0 || title.length > 255) {
        return res.status(400).json({ error: 'title harus berupa teks 1-255 karakter' });
      }
      values.push(title);
      sets.push(`title = $${values.length}`);
    }

    if (body.share_mode !== undefined) {
      if (!SHARE_MODES.has(body.share_mode)) {
        return res.status(400).json({ error: 'share_mode harus "view" atau "edit"' });
      }
      values.push(body.share_mode);
      sets.push(`share_mode = $${values.length}`);
    }

    if (sets.length === 0) {
      return res.status(400).json({ error: 'Kirim title atau share_mode yang mau diubah' });
    }

    values.push(token);
    const { rows } = await pool.query(
      `UPDATE boards SET ${sets.join(', ')} WHERE share_token = $${values.length}
       RETURNING id, title, share_token, share_mode, created_at`,
      values
    );
    if (rows.length === 0) {
      return res.status(404).json({ error: 'Board tidak ditemukan' });
    }

    res.json({ board: rows[0] });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/boards/:token — hapus board beserta semua file gambarnya (hanya mode edit)
router.delete('/:token', async (req, res, next) => {
  const { token } = req.params;
  if (!TOKEN_RE.test(token)) {
    return res.status(404).json({ error: 'Board tidak ditemukan' });
  }

  let filenames = [];
  let client = null;

  try {
    client = await pool.connect();
    await client.query('BEGIN');

    const found = await client.query(
      'SELECT id, share_mode FROM boards WHERE share_token = $1 FOR UPDATE',
      [token]
    );
    if (found.rowCount === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Board tidak ditemukan' });
    }
    if (found.rows[0].share_mode !== 'edit') {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Board ini hanya bisa dilihat' });
    }

    const files = await client.query(
      'SELECT filename FROM board_uploads WHERE board_id = $1',
      [found.rows[0].id]
    );

    // File lama yang dipakai item tapi belum tercatat juga ikut dihapus.
    const itemFiles = await client.query(
      "SELECT image_url FROM board_items WHERE board_id = $1 AND image_url LIKE '%/uploads/%'",
      [found.rows[0].id]
    );
    const toRemove = new Set(files.rows.map((row) => row.filename));
    for (const row of itemFiles.rows) {
      const name = localFilename(row.image_url);
      if (name) toRemove.add(name);
    }
    filenames = [...toRemove];

    // Item, palet, font dan catatan file ikut terhapus lewat ON DELETE CASCADE.
    await client.query('DELETE FROM boards WHERE id = $1', [found.rows[0].id]);
    await client.query('COMMIT');
  } catch (err) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    return next(err);
  } finally {
    if (client) client.release();
  }

  // File dihapus setelah data tersimpan. Bila satu file gagal dihapus,
  // pembersih berkala yang menghabisinya karena catatannya sudah hilang.
  const filesRemoved = await removeFiles(filenames);

  res.json({ deleted: true, files_removed: filesRemoved });
});

// DELETE /api/boards/:token/items/:id — hapus satu item beserta filenya (hanya mode edit)
router.delete('/:token/items/:id', async (req, res, next) => {
  const { token } = req.params;
  const itemId = Number(req.params.id);

  if (!TOKEN_RE.test(token)) {
    return res.status(404).json({ error: 'Board tidak ditemukan' });
  }
  if (!Number.isInteger(itemId) || itemId <= 0) {
    return res.status(400).json({ error: 'id item tidak valid' });
  }

  let filename = null;
  let client = null;

  try {
    client = await pool.connect();
    await client.query('BEGIN');

    const found = await client.query(
      'SELECT id, share_mode FROM boards WHERE share_token = $1',
      [token]
    );
    if (found.rowCount === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Board tidak ditemukan' });
    }
    if (found.rows[0].share_mode !== 'edit') {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Board ini hanya bisa dilihat' });
    }

    const boardId = found.rows[0].id;
    const item = await client.query(
      'SELECT id, image_url FROM board_items WHERE id = $1 AND board_id = $2 FOR UPDATE',
      [itemId, boardId]
    );
    if (item.rowCount === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Item tidak ditemukan di board ini' });
    }

    const candidate = localFilename(item.rows[0].image_url);
    if (candidate) {
      // File yang sama dipakai item lain? Kalau ada, file tetap disimpan.
      const others = await client.query(
        'SELECT count(*)::int AS total FROM board_items WHERE id <> $1 AND image_url = $2',
        [itemId, item.rows[0].image_url]
      );
      // Hanya hapus file yang memang milik board ini. File milik board lain
      // dibiarkan untuk pembersih.
      const owned = await client.query(
        'SELECT 1 FROM board_uploads WHERE filename = $1 AND board_id = $2',
        [candidate, boardId]
      );
      if (others.rows[0].total === 0 && owned.rowCount > 0) filename = candidate;
    }

    // Palet dan font ikut terhapus lewat ON DELETE CASCADE.
    await client.query('DELETE FROM board_items WHERE id = $1', [itemId]);

    if (filename) {
      await client.query('DELETE FROM board_uploads WHERE filename = $1 AND board_id = $2', [
        filename,
        boardId,
      ]);
    }

    await client.query('COMMIT');
  } catch (err) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    return next(err);
  } finally {
    if (client) client.release();
  }

  const fileRemoved = filename ? (await removeFiles([filename])) > 0 : false;

  res.json({ deleted: true, file_removed: fileRemoved });
});

// GET /api/boards/:token/zip — unduh board sebagai ZIP (gambar + board.json)
router.get('/:token/zip', async (req, res, next) => {
  try {
    const { token } = req.params;
    if (!TOKEN_RE.test(token)) {
      return res.status(404).json({ error: 'Board tidak ditemukan' });
    }

    const found = await loadBoardByToken(token);
    if (!found) {
      return res.status(404).json({ error: 'Board tidak ditemukan' });
    }

    res.set('Content-Type', 'application/zip');
    res.set('Content-Disposition', `attachment; filename="moodboard-${token.slice(0, 8)}.zip"`);

    const archive = new ZipArchive();
    archive.on('warning', (err) => console.error('ZIP:', err.message));
    archive.on('error', (err) => {
      console.error('ZIP gagal:', err.message);
      res.destroy(err);
    });
    archive.pipe(res);

    archive.append(JSON.stringify({ board: found.board, items: found.items }, null, 2), {
      name: 'board.json',
    });

    const seen = new Set();
    let number = 0;

    for (const item of found.items) {
      const name = localFilename(item.image_url);
      if (!name || seen.has(name)) continue;
      seen.add(name);

      try {
        await fs.access(filePath(name));
      } catch (err) {
        continue; // File sudah tidak ada; lewati.
      }

      number += 1;
      const label = String(number).padStart(2, '0');
      archive.file(filePath(name), { name: `gambar/${label}-${name}` });
    }

    await archive.finalize();
  } catch (err) {
    next(err);
  }
});

// POST /api/boards/:token/uploads — unggah gambar + palet otomatis (hanya mode edit)
router.post('/:token/uploads', (req, res, next) => {
  receiveImage(req, res, (err) => {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(400).json({ error: `Ukuran gambar maksimal ${MAX_UPLOAD_MB} MB.` });
      }
      if (err.code === 'LIMIT_UNEXPECTED_FILE' || err.code === 'LIMIT_FILE_COUNT') {
        return res.status(400).json({ error: 'Kirim satu gambar di field "image".' });
      }
      if (err.status) {
        return res.status(err.status).json({ error: err.message });
      }
      return next(err);
    }
    saveUpload(req, res).catch(next);
  });
});

// POST /api/boards/:token/items — simpan elemen kanvas (hanya saat share_mode = edit)
router.post('/:token/items', async (req, res, next) => {
  let client = null;
  let inTransaction = false;
  try {
    const { token } = req.params;
    if (!TOKEN_RE.test(token)) {
      return res.status(404).json({ error: 'Board tidak ditemukan' });
    }

    // connect() bisa gagal saat database mati. Panggil di dalam try agar error
    // masuk ke error handler dan server tetap hidup.
    client = await pool.connect();

    await client.query('BEGIN');
    inTransaction = true;

    // Kunci baris board supaya batas item tidak bisa dilewati dua request sekaligus.
    const boardResult = await client.query(
      'SELECT id, share_mode FROM boards WHERE share_token = $1 FOR UPDATE',
      [token]
    );
    if (boardResult.rowCount === 0) {
      await client.query('ROLLBACK');
      inTransaction = false;
      return res.status(404).json({ error: 'Board tidak ditemukan' });
    }

    const board = boardResult.rows[0];
    if (board.share_mode !== 'edit') {
      await client.query('ROLLBACK');
      inTransaction = false;
      return res.status(403).json({ error: 'Board ini hanya bisa dilihat' });
    }

    const countResult = await client.query(
      'SELECT COUNT(*)::int AS total FROM board_items WHERE board_id = $1',
      [board.id]
    );
    if (countResult.rows[0].total >= MAX_ITEMS_PER_BOARD) {
      await client.query('ROLLBACK');
      inTransaction = false;
      return res.status(400).json({
        error: `Board sudah penuh. Maksimal ${MAX_ITEMS_PER_BOARD} item per board.`,
      });
    }

    const validation = validateItem(req.body || {});
    if (validation.errors.length > 0) {
      await client.query('ROLLBACK');
      inTransaction = false;
      return res.status(400).json({ error: 'Data item tidak valid', details: validation.errors });
    }

    const { item, colors } = validation;

    const itemResult = await client.query(
      `INSERT INTO board_items (board_id, type, image_url, pos_x, pos_y, width, height)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, board_id, type, image_url, pos_x, pos_y, width, height, created_at`,
      [board.id, item.type, item.image_url, item.pos_x, item.pos_y, item.width, item.height]
    );
    const savedItem = itemResult.rows[0];

    const palette = [];
    if (item.type === 'image') {
      for (let index = 0; index < colors.length; index += 1) {
        const colorResult = await client.query(
          `INSERT INTO color_palettes (board_item_id, hex_color, order_index)
           VALUES ($1, $2, $3)
           RETURNING hex_color, order_index`,
          [savedItem.id, colors[index], index]
        );
        palette.push(colorResult.rows[0]);
      }
    }

    let font = null;
    if (item.type === 'font') {
      const body = req.body;
      const fontResult = await client.query(
        `INSERT INTO fonts (board_id, board_item_id, font_name, font_source_url, sample_text)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, font_name, font_source_url, sample_text`,
        [
          board.id,
          savedItem.id,
          body.font_name.trim(),
          typeof body.font_source_url === 'string' ? body.font_source_url.slice(0, 2048) : null,
          typeof body.sample_text === 'string' ? body.sample_text : null,
        ]
      );
      font = fontResult.rows[0];
    }

    await client.query('COMMIT');
    inTransaction = false;

    const payload = { item: savedItem, palette };
    if (font) payload.font = font;
    res.status(201).json(payload);
  } catch (err) {
    if (inTransaction) {
      await client.query('ROLLBACK').catch(() => {});
    }
    next(err);
  } finally {
    if (client) client.release();
  }
});

module.exports = router;
