-- 002_board_uploads: catatan file gambar milik tiap board.
-- Dengan tabel ini, jumlah file per board dan pembersihan file yatim tidak
-- perlu menebak dari nama file atau umur file.

BEGIN;

CREATE TABLE IF NOT EXISTS board_uploads (
  id         INTEGER      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  board_id   INTEGER      NOT NULL,
  filename   VARCHAR(255) NOT NULL,
  created_at TIMESTAMP    NOT NULL DEFAULT now(),
  CONSTRAINT board_uploads_board_id_fkey
    FOREIGN KEY (board_id) REFERENCES boards (id) ON DELETE CASCADE,
  CONSTRAINT board_uploads_filename_key UNIQUE (filename)
);

CREATE INDEX IF NOT EXISTS board_uploads_board_id_idx ON board_uploads (board_id);

COMMIT;
