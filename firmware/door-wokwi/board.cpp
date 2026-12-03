// Pins each board has free. The same tables as BOARDS in src/lib/room-config.ts.
#include "room.h"

#if !defined(BOARD_WOKWI_S3) && !defined(BOARD_S3)
const int BOARD_TFT[6] = {-1, -1, -1, -1, -1, -1};
#endif

#if defined(BOARD_CAM)
// AI-Thinker ESP32-CAM: camera, PSRAM and SD take the rest. 33 = the red LED.
static const int FREE[] = {2, 4, 12, 13, 14, 15, 33};
const int BOARD_SDA = -1, BOARD_SCL = -1, BOARD_STATUS_LED = 33;
const bool BOARD_STATUS_ACTIVE_LOW = true;
#elif defined(BOARD_WOKWI_S3) || defined(BOARD_S3)
// ESP32-S3 DevKitC-1 N16R8 (real, or Wokwi's set up the same way): flash 26-32 and octal PSRAM 33-37 are taken,
// 19/20 are USB, 43/44 the serial monitor, 0/3/45/46 strapping pins.
// 48 is the on-board RGB LED (a NeoPixel, so not a plain status LED).
static const int FREE[] = {1, 2, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 21, 38, 39, 40, 41, 42, 47, 48};
const int BOARD_SDA = 8, BOARD_SCL = 9, BOARD_STATUS_LED = -1;
const bool BOARD_STATUS_ACTIVE_LOW = false;
const int BOARD_TFT[6] = {12, 11, 10, 14, 13, 21};   // the S3 kits' colour screen (room-config.ts S3_TFT)
#else
// ESP32 DevKit and the Wokwi ESP32: no flash pins (6-11) or serial (1, 3).
static const int FREE[] = {0, 2, 4, 5, 12, 13, 14, 15, 16, 17, 18, 19, 21, 22, 23, 25, 26, 27, 32, 33, 34, 35, 36, 39};
const int BOARD_SDA = 21, BOARD_SCL = 22, BOARD_STATUS_LED = -1;
const bool BOARD_STATUS_ACTIVE_LOW = false;
#endif

bool boardPinFree(int pin) {
  for (int p : FREE) if (p == pin) return true;
  return false;
}
// The ESP32's 34-39 can only read. The S3 has no input-only pins.
bool boardPinInputOnly(int pin) {
#if CONFIG_IDF_TARGET_ESP32S3
  (void)pin;
  return false;
#else
  return pin >= 34 && pin <= 39;
#endif
}
