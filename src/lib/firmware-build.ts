import { readFile } from "node:fs/promises";
import path from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import { sha256hex } from "./room-logic";
import { isSim, type Board, type RoomConfig } from "./room-config";
import { writeConfig, writeKey } from "./esp-image";

/**
 * Server side of "firmware made for a room": the published build for a board
 * (public/firmware/<folder>/, from PlatformIO) with the room's key and setup
 * written in, and the room's device record pointed at that key.
 */

export const FIRMWARE_FOLDER: Record<Board, string> = {
  "wokwi-door": "wokwi", "wokwi-s3": "wokwi-s3", "esp32-s3": "esp32-s3", "esp32-devkit": "esp32-devkit", "esp32-cam": "esp32-cam",
};
export const FIRMWARE_PARTS = ["bootloader.bin", "partitions.bin", "boot_app0.bin", "firmware.bin", "manifest.json"] as const;

export interface Manifest { name: string; version: string; builds: { chipFamily: string; parts: { path: string; offset: number }[] }[] }

/**
 * One file of the published build, read from the deployment's own files.
 * Not fetched over HTTP from this site: a protected Vercel preview answers
 * the server's own request with a login page. next.config.ts includes
 * public/firmware in these routes' server bundle (outputFileTracingIncludes).
 */
export async function publishedFile(board: Board, name: string): Promise<Uint8Array> {
  const file = path.join(process.cwd(), "public", "firmware", FIRMWARE_FOLDER[board], name);
  try {
    return new Uint8Array(await readFile(file));
  } catch {
    throw new Error(`${FIRMWARE_FOLDER[board]}/${name} is missing`);
  }
}

export async function publishedManifest(board: Board): Promise<Manifest> {
  try {
    return JSON.parse(new TextDecoder().decode(await publishedFile(board, "manifest.json")));
  } catch (e) {
    throw e instanceof SyntaxError ? new Error(`${FIRMWARE_FOLDER[board]}/manifest.json is not valid`) : e;
  }
}

/** The app image with this room's key and setup in it. */
export const personalise = (app: Uint8Array, key: string, config: RoomConfig) => writeConfig(writeKey(app, key), config);

/**
 * Point the room's device record at a new key (the old device stops working;
 * the room keeps its id and history) with this board and setup.
 */
export async function connectRoom(db: SupabaseClient, f: { id: string; name: string }, key: string,
  board: Board, config: RoomConfig): Promise<{ ok: true } | { ok: false; error: string }> {
  const row = {
    label: `${f.name} ${config.lock ? "door" : "room"}`, key_hash: sha256hex(key), active: true,
    connection: isSim(board) ? "wokwi" : "mqtt", last_seen_at: null,
  };
  const { data: existing } = await db.from("room_devices").select("id, config_version").eq("facility_id", f.id).maybeSingle();
  const full = { ...row, board, config, config_version: (existing?.config_version ?? 0) + 1 };
  const save = (r: Record<string, unknown>) => existing
    ? db.from("room_devices").update(r).eq("id", existing.id)
    : db.from("room_devices").insert({ facility_id: f.id, ...r });
  let { error } = await save(full);
  if (error && /room_devices_board_check/.test(error.message))   // a board the database does not know yet
    return { ok: false, error: `Run supabase/upgrade-room-s3.sql first (the database does not know the ${board} board).` };
  if (error && /board|config/.test(error.message)) ({ error } = await save(row));   // before upgrade-room-config.sql
  return error ? { ok: false, error: error.message } : { ok: true };
}
