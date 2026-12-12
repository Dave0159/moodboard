'use strict';

// Runner migration sederhana: jalankan file .sql di db/migrations secara berurutan.
// Versi yang sudah jalan dicatat di tabel schema_migrations.
// Pakai: npm run db:migrate   |   npm run db:rollback

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { pool } = require('../server/config/db');

const MIGRATIONS_DIR = path.join(__dirname, 'migrations');
const DOWN = process.argv[2] === 'down';

function migrationFiles() {
  return fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql') && !f.endsWith('.down.sql'))
    .sort();
}

async function ensureTable() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version    VARCHAR(255) PRIMARY KEY,
      applied_at TIMESTAMP NOT NULL DEFAULT now()
    )
  `);
}

async function up() {
  const { rows } = await pool.query('SELECT version FROM schema_migrations');
  const done = new Set(rows.map((r) => r.version));
  let count = 0;

  for (const file of migrationFiles()) {
    if (done.has(file)) continue;
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
    console.log(`[up]   ${file}`);
    await pool.query(sql);
    await pool.query('INSERT INTO schema_migrations (version) VALUES ($1)', [file]);
    count += 1;
  }

  console.log(count === 0 ? 'Tidak ada migration baru.' : `${count} migration diterapkan.`);
}

async function down() {
  const { rows } = await pool.query(
    'SELECT version FROM schema_migrations ORDER BY version DESC LIMIT 1'
  );
  if (rows.length === 0) {
    console.log('Tidak ada migration untuk di-rollback.');
    return;
  }

  const version = rows[0].version;
  const downFile = version.replace(/\.sql$/, '.down.sql');
  const downPath = path.join(MIGRATIONS_DIR, downFile);

  if (!fs.existsSync(downPath)) {
    throw new Error(`File rollback tidak ada: ${downFile}`);
  }

  console.log(`[down] ${version}`);
  const sql = fs.readFileSync(downPath, 'utf8');
  await pool.query(sql);
  await pool.query('DELETE FROM schema_migrations WHERE version = $1', [version]);
  console.log(`Rollback ${version} selesai.`);
}

(async () => {
  try {
    await ensureTable();
    if (DOWN) {
      await down();
    } else {
      await up();
    }
    await pool.end();
  } catch (err) {
    console.error('Migration gagal:', err.message);
    await pool.end().catch(() => {});
    process.exit(1);
  }
})();
