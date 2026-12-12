'use strict';

// Penyimpanan file gambar unggahan.
// Tabel board_uploads mencatat file milik tiap board, jadi tidak ada pembersihan
// yang menebak dari nama file atau umur file.

const fs = require('fs/promises');
const path = require('path');
const { pool } = require('../config/db');

const UPLOAD_DIR = path.join(__dirname, '..', '..', 'uploads');

// Unggahan yang tidak dipakai item mana pun baru dihapus setelah umur ini,
// supaya gambar yang baru diunggah tidak hilang sebelum disimpan ke board.
const unusedAgeEnv = Number(process.env.UPLOAD_ORPHAN_MIN_AGE_MS);
const UNUSED_MIN_AGE_MS =
  process.env.UPLOAD_ORPHAN_MIN_AGE_MS === undefined || !Number.isFinite(unusedAgeEnv) || unusedAgeEnv < 0
    ? 6 * 60 * 60 * 1000
    : unusedAgeEnv;

// Jarak antar pembersihan otomatis di dalam server. 0 = matikan.
const CLEAN_INTERVAL_MS =
  process.env.UPLOAD_CLEAN_INTERVAL_MS === undefined
    ? 6 * 60 * 60 * 1000
    : Number(process.env.UPLOAD_CLEAN_INTERVAL_MS) || 0;

function filePath(filename) {
  return path.join(UPLOAD_DIR, filename);
}

// Ambil nama file lokal dari image_url. URL luar atau URL absolut dianggap
// bukan file milik server ini.
function localFilename(imageUrl) {
  if (typeof imageUrl !== 'string') return null;
  const clean = imageUrl.split('?')[0].split('#')[0];
  const match = /^\/uploads\/([A-Za-z0-9._-]+)$/.exec(clean);
  return match ? match[1] : null;
}

async function removeFiles(filenames) {
  let removed = 0;
  for (const name of filenames) {
    try {
      await fs.unlink(filePath(name));
      removed += 1;
    } catch (err) {
      if (err.code !== 'ENOENT') console.error(`Gagal hapus ${name}:`, err.message);
    }
  }
  return removed;
}

// Hapus file di disk yang tidak tercatat, baris tanpa file, dan unggahan lama
// yang tidak dipakai item mana pun.
async function cleanUploads() {
  const result = { orphanFiles: 0, staleRows: 0, unusedFiles: 0 };

  // Baca isi folder dulu, baru catatan DB. Urutannya penting: unggahan menulis
  // catatan sebelum file. Jadi file yang terlihat di disk pasti catatannya sudah
  // ada saat kueri berikutnya jalan, dan file itu tidak salah dihapus.
  let names = [];
  try {
    names = await fs.readdir(UPLOAD_DIR);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    return result;
  }
  const onDisk = names.filter((name) => name !== '.gitkeep');

  const { rows } = await pool.query('SELECT filename FROM board_uploads');
  const recorded = new Set(rows.map((row) => row.filename));

  // File lama (sebelum ada tabel board_uploads) tetap dipakai item, jadi jangan
  // dihapus walaupun belum tercatat.
  const used = await pool.query(
    "SELECT image_url FROM board_items WHERE image_url LIKE '/uploads/%'"
  );
  for (const row of used.rows) {
    const match = /\/uploads\/([^/?#]+)$/.exec(row.image_url || '');
    if (match) recorded.add(match[1]);
  }

  result.orphanFiles = await removeFiles(onDisk.filter((name) => !recorded.has(name)));

  // Catatan yang filenya tidak ada (mis. server mati saat menulis file). Jeda
  // satu menit melindungi unggahan yang catatannya baru dibuat.
  const present = new Set(onDisk);
  const missing = rows.filter((row) => !present.has(row.filename)).map((row) => row.filename);
  if (missing.length > 0) {
    const deleted = await pool.query(
      `DELETE FROM board_uploads
        WHERE filename = ANY($1::text[])
          AND created_at < now() - interval '1 minute'
        RETURNING filename`,
      [missing]
    );
    result.staleRows = deleted.rowCount;
  }

  const unused = await pool.query(
    `DELETE FROM board_uploads bu
      WHERE bu.created_at < now() - ($1::bigint * interval '1 millisecond')
        AND NOT EXISTS (
          SELECT 1 FROM board_items bi
           WHERE bi.image_url LIKE '%/uploads/' || bu.filename
        )
      RETURNING bu.filename`,
    [UNUSED_MIN_AGE_MS]
  );

  result.unusedFiles = await removeFiles(unused.rows.map((row) => row.filename));
  return result;
}

module.exports = {
  UPLOAD_DIR,
  CLEAN_INTERVAL_MS,
  cleanUploads,
  filePath,
  localFilename,
  removeFiles,
};
