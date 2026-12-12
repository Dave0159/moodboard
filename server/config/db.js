'use strict';

require('dotenv').config();
const { Pool } = require('pg');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
});

// Koneksi yang menganggur bisa putus saat database mati. Tanpa handler ini
// event 'error' membuat proses Node berhenti.
pool.on('error', (err) => {
  console.error('Koneksi database terputus:', err.message);
});

module.exports = { pool };

fly secrets list
fly logs
