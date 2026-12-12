# Moodboard Kolaborasi (Web App)

Platform kolaborasi asset & moodboard desain ringan. Tahap saat ini: struktur proyek + skema database.

## Tech stack

- Frontend: JavaScript + Fabric.js + ColorThief (`public/`)
- Backend: Node.js + Express (`server/`)
- Database: PostgreSQL (`db/`)
- File gambar: object storage (atau folder `uploads/` untuk lokal)

## Struktur folder

```
.
├── public/                  # frontend (landing, editor kanvas, tampilan share)
│   ├── css/
│   └── js/
├── server/
│   ├── app.js               # setup Express + static file
│   ├── index.js             # entry point server + pembersih berkala
│   ├── config/db.js         # koneksi PostgreSQL (pg Pool)
│   ├── routes/boards.js     # route API board
│   └── services/uploads.js  # penyimpanan file + pembersihan
├── db/
│   ├── migrate.js           # runner migration
│   ├── clean-uploads.js     # pembersihan manual
│   └── migrations/
│       ├── 001_init.sql
│       ├── 002_board_uploads.sql
│       └── *.down.sql
├── uploads/                 # penyimpanan gambar lokal (dev)
├── .env.example
└── package.json
```

## Menjalankan

```bash
cp .env.example .env      # isi DATABASE_URL
npm install
npm run db:migrate        # buat tabel
npm run db:rollback       # batalkan migration terakhir
npm start                 # http://localhost:3000
```

## Skema database

Ikut dokumen bagian 5.

- `boards` — `id`, `title`, `share_token` (UNIQUE), `share_mode` (`view`/`edit`, default `view`), `created_at`
- `board_items` — `id`, `board_id` (FK), `type` (enum: image/font/palette), `image_url`, `pos_x`, `pos_y`, `width`, `height`, `created_at`
- `color_palettes` — `id`, `board_item_id` (FK), `hex_color` (VARCHAR(7)), `order_index`
- `fonts` — `id`, `board_id` (FK), `board_item_id` (FK, posisi di kanvas, boleh NULL), `font_name`, `font_source_url`, `sample_text`

Semua relasi memakai `ON DELETE CASCADE`. `id` memakai `INTEGER GENERATED ALWAYS AS IDENTITY`.

Palet warna selalu milik satu gambar (`color_palettes.board_item_id`). Palet tidak dibuat sebagai elemen terpisah di kanvas.

## API

| Method | Path | Keterangan |
| --- | --- | --- |
| `POST` | `/api/boards` | Buat board baru. Balas `201 { board }`. |
| `GET` | `/api/boards/:token` | Ambil board + item lewat share token. |
| `DELETE` | `/api/boards/:token` | Hapus board beserta item, palet, font dan file gambarnya. Butuh `share_mode = edit`. Balas `{ deleted, files_removed }`. |
| `DELETE` | `/api/boards/:token/items/:id` | Hapus satu item. File gambarnya ikut dihapus bila tidak dipakai item lain. Balas `{ deleted, file_removed }`. |
| `GET` | `/api/boards/:token/zip` | Unduh board sebagai ZIP: `board.json` + gambar di folder `gambar/`. |
| `PATCH` | `/api/boards/:token` | Ubah judul atau `share_mode`. Butuh `share_mode = edit`. |
| `POST` | `/api/boards/:token/items` | Simpan item kanvas. Butuh `share_mode = edit`. |
| `POST` | `/api/boards/:token/uploads` | Unggah gambar (field `image`, multipart). Balas `201 { image_url, palette, width, height, thumbnail_width, thumbnail_height }`. Butuh `share_mode = edit`. |
| `GET` | `/api/health` | Cek server hidup. |

Batas pemakaian (bisa diatur lewat env):

- `BOARD_RATE_LIMIT` board baru per IP setiap `BOARD_RATE_WINDOW_MS` milidetik (default 10 per 10 menit). Lewat batas → `429`.
- `MAX_ITEMS_PER_BOARD` item per board (default 200). Lewat batas → `400`.
- `UPLOAD_MAX_BYTES` ukuran maksimal satu file gambar (default 5 MB). Lewat batas → `400`.
- `UPLOAD_THUMB_MAX_PX` sisi terpanjang thumbnail (default 1024 piksel).
- `MAX_UPLOADS_PER_BOARD` jumlah gambar tersimpan per board (default 100). Lewat batas → `429`.
- `UPLOAD_RATE_LIMIT` unggahan per IP setiap `UPLOAD_RATE_WINDOW_MS` milidetik (default 20 per 10 menit). Lewat batas → `429`.
- `UPLOAD_ORPHAN_MIN_AGE_MS` umur minimal unggahan yang belum dipakai item sebelum dihapus (default 6 jam).
- `UPLOAD_CLEAN_INTERVAL_MS` jarak pembersihan otomatis di server (default 6 jam, `0` = mati).

## Unggah gambar + palet otomatis

`POST /api/boards/:token/uploads` menerima satu file gambar (PNG, JPG, WebP, GIF, AVIF). Server mengecilkan gambar sampai sisi terpanjang `UPLOAD_THUMB_MAX_PX` (gambar kecil tidak diperbesar), lalu menyimpannya di `uploads/` dengan nama acak. Yang disimpan adalah versi kecil, jadi kanvas tetap ringan.

Balasan berisi `image_url` versi kecil, ukuran asli di `width` dan `height`, ukuran file kecil di `thumbnail_width` dan `thumbnail_height`, serta sampai 6 warna dominan di `palette` (ColorThief, dekode oleh `sharp`). Palet diambil dari versi kecil karena warnanya sama.

Setiap file dicatat di tabel `board_uploads` (board_id, filename, created_at). Kuota per board dihitung dari tabel ini. Tidak ada penebakan dari nama file.

### Hapus board

`DELETE /api/boards/:token` menghapus board beserta item, palet, font dan semua file gambarnya dalam satu transaksi. File dihapus setelah data terhapus. Di halaman share mode edit ada tombol "Hapus board" dengan konfirmasi.

### Membersihkan file tidak terpakai

Yang dibersihkan:

1. File di `uploads/` yang tidak punya catatan di `board_uploads` dan tidak dipakai item mana pun (file yatim). File lama yang sudah tercatat lewat `board_items.image_url` tetap disimpan.
2. Catatan yang filenya sudah tidak ada di disk.
3. Unggahan yang tidak dipakai item mana pun dan umurnya lebih dari `UPLOAD_ORPHAN_MIN_AGE_MS`.

Pembersihan jalan otomatis di dalam server: 5 detik setelah start, lalu tiap `UPLOAD_CLEAN_INTERVAL_MS`. Untuk menjalankan manual:

```bash
npm run uploads:clean
```

Form "Tambah gambar" di halaman share memakai endpoint ini: pilih file, lalu palet terisi sendiri. URL gambar bisa tetap ditempel manual, tetapi tanpa palet otomatis.

Bila database tidak bisa dihubungi, server tetap hidup dan membalas `503`.

## Halaman

- `/` — landing page. Tombol "Mulai Tanpa Login" membuat board baru.
- `/b/:token` — halaman share. Isi board tampil di kanvas. Bila `share_mode` = `edit`, form "Tambah gambar" dan "Tambah font" muncul. Bila `view`, halaman hanya menampilkan isi board.

Halaman share menampilkan "Board tidak ditemukan" bila token salah.

