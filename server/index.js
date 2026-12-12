'use strict';

require('dotenv').config();
const app = require('./app');
const { CLEAN_INTERVAL_MS, cleanUploads } = require('./services/uploads');

const port = Number(process.env.PORT) || 3000
  ;

// Pembersihan berkala di dalam server, jadi file yatim tidak menumpuk walaupun
// perintah manual tidak pernah dijalankan.
function startUploadCleaner() {
  if (!CLEAN_INTERVAL_MS || CLEAN_INTERVAL_MS <= 0) {
    console.log('Pembersihan file upload otomatis dimatikan.');
    return;
  }

  let running = false;

  const run = async () => {
    if (running) return;
    running = true;
    try {
      const result = await cleanUploads();
      const total = result.orphanFiles + result.staleRows + result.unusedFiles;
      if (total > 0) {
        console.log(
          `Pembersihan file upload: yatim ${result.orphanFiles}, ` +
            `catatan tanpa file ${result.staleRows}, tidak terpakai ${result.unusedFiles}.`
        );
      }
    } catch (err) {
      console.error('Pembersihan file upload gagal:', err.message);
    } finally {
      running = false;
    }
  };

  setTimeout(run, 5000).unref();
  setInterval(run, CLEAN_INTERVAL_MS).unref();
  const jeda =
    CLEAN_INTERVAL_MS < 60000
      ? `${Math.round(CLEAN_INTERVAL_MS / 1000)} detik`
      : `${Math.round(CLEAN_INTERVAL_MS / 60000)} menit`;
  console.log(`Pembersihan file upload jalan tiap ${jeda}.`);
}

// Pesan jelas di log hosting bila env var wajib belum diisi.
if (!process.env.DATABASE_URL) {
  console.warn('DATABASE_URL belum diisi. Semua permintaan ke database akan gagal.');
}

app.listen(port, '0.0.0.0', () => {
  console.log(`Server jalan di http://localhost:${port}`);
  startUploadCleaner();
});
