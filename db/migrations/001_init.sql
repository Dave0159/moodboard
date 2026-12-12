-- 001_init: skema awal sesuai dokumen perencanaan bagian 5 "Struktur Tabel Database".
-- Nama tabel, nama kolom dan relasi tidak diubah dari dokumen.

BEGIN;

-- ENUM tipe elemen kanvas
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'board_item_type') THEN
    CREATE TYPE board_item_type AS ENUM ('image', 'font', 'palette');
  END IF;
END
$$;

-- Tabel boards
CREATE TABLE IF NOT EXISTS boards (
  id          INTEGER      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  title       VARCHAR(255) NOT NULL,
  share_token VARCHAR(64)  NOT NULL,
  share_mode  VARCHAR(10)  NOT NULL DEFAULT 'view',
  created_at  TIMESTAMP    NOT NULL DEFAULT now(),
  CONSTRAINT boards_share_token_key UNIQUE (share_token),
  -- tautan berbagi: hanya lihat atau boleh edit
  CONSTRAINT boards_share_mode_check CHECK (share_mode IN ('view', 'edit'))
);

-- Tabel board_items
CREATE TABLE IF NOT EXISTS board_items (
  id         INTEGER          GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  board_id   INTEGER          NOT NULL,
  type       board_item_type  NOT NULL,
  image_url  VARCHAR(2048),
  pos_x      FLOAT            NOT NULL DEFAULT 0,
  pos_y      FLOAT            NOT NULL DEFAULT 0,
  width      FLOAT            NOT NULL DEFAULT 0,
  height     FLOAT            NOT NULL DEFAULT 0,
  created_at TIMESTAMP        NOT NULL DEFAULT now(),
  CONSTRAINT board_items_board_id_fkey
    FOREIGN KEY (board_id) REFERENCES boards (id) ON DELETE CASCADE,
  -- gambar wajib punya lokasi file; elemen font/palette tidak
  CONSTRAINT board_items_image_url_required
    CHECK (type <> 'image' OR image_url IS NOT NULL),
  CONSTRAINT board_items_width_positive CHECK (width >= 0),
  CONSTRAINT board_items_height_positive CHECK (height >= 0)
);

-- Tabel color_palettes
CREATE TABLE IF NOT EXISTS color_palettes (
  id             INTEGER     GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  board_item_id  INTEGER     NOT NULL,
  hex_color      VARCHAR(7)  NOT NULL,
  order_index    INTEGER     NOT NULL DEFAULT 0,
  CONSTRAINT color_palettes_board_item_id_fkey
    FOREIGN KEY (board_item_id) REFERENCES board_items (id) ON DELETE CASCADE,
  CONSTRAINT color_palettes_hex_color_format
    CHECK (hex_color ~ '^#[0-9A-Fa-f]{6}$')
);

-- Tabel fonts
-- board_item_id = posisi font di kanvas (elemen board_items dengan type 'font').
-- NULL bila font baru disimpan di board, belum ditempatkan.
CREATE TABLE IF NOT EXISTS fonts (
  id              INTEGER      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  board_id        INTEGER      NOT NULL,
  board_item_id   INTEGER,
  font_name       VARCHAR(255) NOT NULL,
  font_source_url VARCHAR(2048),
  sample_text     TEXT,
  CONSTRAINT fonts_board_id_fkey
    FOREIGN KEY (board_id) REFERENCES boards (id) ON DELETE CASCADE,
  CONSTRAINT fonts_board_item_id_fkey
    FOREIGN KEY (board_item_id) REFERENCES board_items (id) ON DELETE CASCADE,
  CONSTRAINT fonts_board_item_id_key UNIQUE (board_item_id)
);

-- Index untuk query berdasarkan board / elemen
CREATE INDEX IF NOT EXISTS board_items_board_id_idx     ON board_items (board_id);
CREATE INDEX IF NOT EXISTS color_palettes_item_id_idx   ON color_palettes (board_item_id);
CREATE INDEX IF NOT EXISTS fonts_board_id_idx           ON fonts (board_id);

COMMIT;
