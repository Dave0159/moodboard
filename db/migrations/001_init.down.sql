-- Rollback untuk 001_init

BEGIN;

DROP INDEX IF EXISTS fonts_board_id_idx;
DROP INDEX IF EXISTS color_palettes_item_id_idx;
DROP INDEX IF EXISTS board_items_board_id_idx;

DROP TABLE IF EXISTS fonts;
DROP TABLE IF EXISTS color_palettes;
DROP TABLE IF EXISTS board_items;
DROP TABLE IF EXISTS boards;

DROP TYPE IF EXISTS board_item_type;

COMMIT;
