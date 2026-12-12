'use strict';

const path = require('path');
const express = require('express');

const boardsRouter = require('./routes/boards');

const app = express();

// Satu lapis proxy di depan app (mis. reverse proxy hosting), supaya req.ip
// berisi alamat pengunjung dan bukan alamat proxy.
app.set('trust proxy', 1);

app.use(express.json({ limit: '1mb' }));
app.use('/uploads', express.static(path.join(__dirname, '..', 'uploads')));
app.use(express.static(path.join(__dirname, '..', 'public')));

app.get('/api/health', (req, res) => {
  res.json({ status: 'ok' });
});

// Halaman share: /b/:token. Token dibaca oleh board.js dari URL.
app.get('/b/:token', (req, res) => {
  res.sendFile(path.join(__dirname, '..', 'public', 'board.html'));
});

app.use('/api/boards', boardsRouter);

app.use('/api', (req, res) => {
  res.status(404).json({ error: 'Endpoint tidak ditemukan' });
});

// Kode error dari driver pg saat database tidak bisa dihubungi.
const DB_DOWN_CODES = new Set(['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', '57P01', '57P03']);

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error(err);
  // Balasan sudah dikirim (mis. unduhan ZIP yang gagal di tengah jalan).
  if (res.headersSent) return res.destroy();
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Body JSON tidak valid' });
  }
  if (DB_DOWN_CODES.has(err.code)) {
    return res.status(503).json({ error: 'Database sedang tidak bisa dihubungi. Coba lagi nanti.' });
  }
  res.status(500).json({ error: 'Terjadi kesalahan di server' });
});

module.exports = app;
