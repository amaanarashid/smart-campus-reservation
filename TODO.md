# FYP to-do

Last updated 26 Nov 2026. Finals are in Feb 2027.

Tick things off as you go. Anything you run in Supabase also changes the live site, because local and live share the same project.

## 1. Do now: missed-booking strikes (built today)

- [ ] Run `npm run build` locally (I couldn't check this part).
- [ ] Run `supabase/upgrade-strikes.sql` in Supabase, after `upgrade-staff-bookings.sql`.
- [ ] Click through it once:
  - as a student: "Can't make it" on a booking that is too late to cancel, and the banner after 2 or 3 missed bookings
  - as a manager: "Remove strike" next to a no-show
  - as an admin: the "Missed (30 d)" column and "Clear" in Users
- [ ] Commit and push. Lots of other work is uncommitted too (allocate, room overview, room glance, ideas panel and more).
- [ ] Show Dr Mukil the plan: "cancelling is free, not turning up costs you".
- [x] Decide whether a very late "Can't make it" should count as half a strike. Decided: no, it stays free (a cost on releasing makes ghosting look better; fair-use limits cover hoarding). Late releases are shown to admins in Users so abuse is visible.
- [ ] Add strikes to the report. They answer the "no-shows cost nothing" line in the problem statement.

## 2. Database and setup

- [x] Run every migration in Supabase, in order, up to `upgrade-strikes.sql` (list in `supabase/README.md`). Check that `upgrade-noshow.sql`, `upgrade-room-config.sql` and `upgrade-staff-bookings.sql` have been run.
- [x] Add `<site>/reset-password` to Supabase → Auth → URL Configuration → Redirect URLs, then test forgot password.
- [x] Check the Vercel env vars: `SUPABASE_SERVICE_ROLE_KEY`, `ROOM_CODE_SECRET`, `MQTT_*`, `AI_*`. Redeploy after any change.
- [x] Remove the seed data (`seed-test-data-remove.sql`) before any real use.

## 3. Security clean-up

- [ ] In EMQX, delete the old shared MQTT login (its password is in the git history).
- [ ] Delete the unused EMQX API key.
- [ ] Re-key the demo device.

## 4. Smart room (library room)

- [ ] Try the real board: ESP32-S3 / DevKit / ESP32-CAM, installed from the live site in the browser.
- [ ] Learn the library AC's IR remote and switch the real AC on and off.
- [ ] Build the enclosure (ESP32 + lights + IR blaster) and 3D print the parts.
- [ ] Live test: countdown, +30 min extend, overstay alert, NeoPixel ring, remote control over MQTT.
- [ ] Check that the 3D twin updates live and the energy chart shows real data.
- [ ] Measure the live MQTT round trip (`scripts/eval/live-metrics.sql`).
- [ ] Per-device EMQX logins: wait until EMQX stops returning 403, then switch them on.

## 5. Evaluation

- [ ] Get Dr Mukil to confirm "no human participants" in the log sheet, so SUS stays "not tested".
- [x] Re-run the full accessibility audit (22 screens) and the KLM times. Done 28 Nov: 66/66 checks, 0 violations. The new suggestion cards and the strike UI came after the last run.
- [ ] Run `live-metrics.sql` on whatever real or demo use exists: suggestion acceptance, no-shows before and after.
- [ ] Once there are 200+ finished bookings and 20+ no-shows: Admin → Analytics → No-show prediction → Retrain.

## 6. Report

- [ ] Chapter 4: swap the sample-data screenshots (Figs 4.5, 4.6, 4.8) for real ones, and use a real Wokwi screenshot for Fig 4.7.
- [ ] Write Chapter 5.
- [ ] Write Chapter 6. The smart room's presence sensing partly covers the "occupancy sensors" future work from Phase 1.
- [ ] Merge with Phase 1, under 20,000 words in total.

## Optional (only if there's time)

- Batch allocation
- Email notifications
- Firmware updates over Wi-Fi (OTA)
- Device health: version badge and offline alert
- Device TLS certificate checks (the device uses `setInsecure()` for now)
- ESP32-CAM people count
