-- =========================================================================
--  Smart room: ESP32-S3 boards (re-runnable)
--  Run after upgrade-room-config.sql.
--
--  Adds two board names the devices can report:
--    wokwi-s3   Wokwi's ESP32-S3-DevKitC-1 (colour screen + IR), from the app
--    esp32-s3   a real ESP32-S3 N16R8 (firmware still to come; allowed now so
--               the real board needs no second migration)
--  Nothing else changes: the setup JSON already holds any parts and pins.
-- =========================================================================

alter table public.room_devices drop constraint if exists room_devices_board_check;
alter table public.room_devices add constraint room_devices_board_check
  check (board is null or board in ('wokwi-door', 'wokwi-s3', 'esp32-devkit', 'esp32-cam', 'esp32-s3'));

-- a board name the device sent, or the old default for its connection type
create or replace function public.room_board(p_board text, p_connection text) returns text
language sql immutable set search_path = public as $$
  select case when p_board in ('wokwi-door', 'wokwi-s3', 'esp32-devkit', 'esp32-cam', 'esp32-s3') then p_board
              when p_connection = 'mqtt' then 'esp32-devkit' else 'wokwi-door' end;
$$;
revoke all on function public.room_board(text, text) from public, anon, authenticated;
