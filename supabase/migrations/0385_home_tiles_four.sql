set lock_timeout = '3s';
set statement_timeout = '30s';
alter table home_tile_prefs drop constraint if exists home_tile_prefs_tiles_check;
alter table home_tile_prefs add constraint home_tile_prefs_tiles_check
  check (cardinality(tiles) between 3 and 4 and array_position(tiles, null) is null);
