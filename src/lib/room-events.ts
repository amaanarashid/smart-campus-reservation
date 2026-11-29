/** What each room_events kind means, for room logs (room page + manager overview). */
export const EVENT_LABEL: Record<string, string> = {
  unlock_ok: "Door unlocked with code", unlock_denied: "Wrong code at the door",
  door_open: "Door opened", door_closed: "Door closed",
  presence_on: "People detected", presence_off: "Room empty",
  lights_on: "Lights on", lights_off: "Lights off", ac_on: "Air-con on", ac_off: "Air-con off",
  reminder: "End-of-booking reminder", booking_ended: "Booking ended", overstay: "Still occupied after the end",
  extended: "Booking extended", extend_denied: "Extension refused", released_early: "Early release check",
  temperature: "Temperature reading", ir_learned: "Air-con remote learned", ac_no_response: "Air-con not cooling",
};
/** Kinds shown as warnings. */
export const WARN = new Set(["unlock_denied", "overstay", "extend_denied", "ac_no_response"]);
