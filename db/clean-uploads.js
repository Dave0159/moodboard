'use strict';

// Pembersihan manual: hapus file yatim dan unggahan yang tidak dipakai item.
// Server juga menjalankan pembersihan yang sama secara berkala.
// Pakai: npm run uploads:clean

require('dotenv').config();
const { pool } = require('../server/config/db');
const { cleanUploads } = require('../server/services/uploads');

cleanUploads()
  .then((result) => {
    console.log(
      `Selesai. File yatim dihapus ${result.orphanFiles}, ` +
        `catatan tanpa file ${result.staleRows}, unggahan tidak terpakai ${result.unusedFiles}.`
    );
  })
  .catch((err) => {
    console.error('Pembersihan gagal:', err.message);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
