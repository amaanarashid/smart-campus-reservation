// The colour screen: a 1.47" ST7789, 172 x 320, portrait, on SPI.
//
// Wokwi has no ST7789, so the Wokwi builds drive its ILI9341 (240 x 320, the
// same SPI wiring) and draw in a 172-wide strip in the middle, with a grey
// edge where the real screen ends. The layout is the same either way.
//
// A frame is drawn in 8 strips of 40 rows: each strip is drawn in memory
// (14 KB, not 110 KB for the whole screen) and sent in one go, so there is no
// flicker, and only when something on the screen changed.
#include "room.h"
#include <WiFi.h>
#include <SPI.h>
#include <Adafruit_GFX.h>
#include <Adafruit_ST7789.h>
#include <PubSubClient.h>
#ifdef BOARD_WOKWI
#include <Adafruit_ILI9341.h>
#endif

extern PubSubClient mqtt;

static const int W = 172, H = 320;
static const long COUNTDOWN_S = 600;     // same as the OLED

static const int ROWS = 40;              // rows per strip: H / ROWS strips

// The whole 172 x 320 screen to draw on, but only ROWS rows of it kept in
// memory: everything outside the strip at `top` is skipped. Drawing the frame
// once per strip costs a little CPU and saves ~96 KB.
class Strip : public Adafruit_GFX {
 public:
  uint16_t *buf;
  int16_t top = 0;
  Strip() : Adafruit_GFX(W, H) { buf = (uint16_t *)malloc(W * ROWS * 2); }
  void drawPixel(int16_t x, int16_t y, uint16_t c) override {
    y -= top;
    if (x >= 0 && x < W && y >= 0 && y < ROWS) buf[x + y * W] = c;
  }
  void drawFastHLine(int16_t x, int16_t y, int16_t w, uint16_t c) override {
    y -= top;
    if (y < 0 || y >= ROWS) return;
    if (x < 0) { w += x; x = 0; }
    if (x + w > W) w = W - x;
    for (uint16_t *p = buf + x + y * W; w > 0; w--) *p++ = c;
  }
  void drawFastVLine(int16_t x, int16_t y, int16_t h, uint16_t c) override {
    if (h < 0) { y += h + 1; h = -h; }
    if (x < 0 || x >= W) return;
    int16_t a = max<int16_t>(y - top, 0), b = min<int16_t>(y - top + h, ROWS);
    for (int16_t r = a; r < b; r++) buf[x + r * W] = c;
  }
  void fillRect(int16_t x, int16_t y, int16_t w, int16_t h, uint16_t c) override {
    int16_t a = max<int16_t>(y, top), b = min<int16_t>(y + h, top + ROWS);
    for (int16_t r = a; r < b; r++) drawFastHLine(x, r, w, c);
  }
  void fillScreen(uint16_t c) override { for (int i = 0; i < W * ROWS; i++) buf[i] = c; }
};

static Adafruit_SPITFT *panel = nullptr;
static Strip *frame = nullptr;
static int xoff = 0;                     // where the 172-px strip starts on the panel
static String lastKey = "", lastUrgent = "";
static unsigned long lastDrawAt = 0;
static bool firstFrame = true;

// colours (RGB565), close to the app's theme
static const uint16_t BG = 0x0000, CARD = 0x2124, EDGE = 0x4208, TEXT = 0xFFFF, MUTED = 0x9CF3;
static const uint16_t CRIMSON = 0xA8C7, RED = 0xF26A, GREEN = 0x2D0B, AMBER = 0xE500, BLUE = 0x3C1C, YELLOW = 0xEDE5;

bool tftBegin(const RoomConfig &c) {
  Serial.printf("Screen: starting the colour TFT (SCK %d, MOSI %d, CS %d, DC %d, RST %d, BL %d)\n",
                c.pinSck, c.pinMosi, c.pinCs, c.pinDc, c.pinRst, c.pinBl);
  if (c.pinBl >= 0) { pinMode(c.pinBl, OUTPUT); digitalWrite(c.pinBl, HIGH); }
  SPI.begin(c.pinSck, -1, c.pinMosi, c.pinCs);
#ifdef BOARD_WOKWI
  Adafruit_ILI9341 *d = new Adafruit_ILI9341(&SPI, c.pinDc, c.pinCs, c.pinRst);
  d->begin(40000000);
  xoff = (240 - W) / 2;
  d->fillScreen(BG);
  d->drawFastVLine(xoff - 1, 0, H, EDGE);          // where the real 172-px screen ends
  d->drawFastVLine(xoff + W, 0, H, EDGE);
#else
  Adafruit_ST7789 *d = new Adafruit_ST7789(&SPI, c.pinCs, c.pinDc, c.pinRst);
  d->init(W, H);                                   // 172 x 320: the panel sits 34 px in (the library knows)
  d->setSPISpeed(20000000);                       // 40 MHz was too fast on jumper wires
  xoff = 0;
  d->fillScreen(BG);
#endif
  panel = d;
  frame = new Strip();
  if (!frame->buf) { delete frame; frame = nullptr; }
  Serial.printf("Screen: colour TFT started%s, %u KB memory left\n",
                frame ? "" : ", but no memory to draw with", ESP.getFreeHeap() / 1024);
  lastKey = "";
  return frame != nullptr;
}

// ------------------------------------------------------------ helpers --
static Adafruit_GFX &gfx() { return *frame; }

// Draw a whole frame (`f` draws everything, at screen coordinates) strip by strip.
template <class F> static void paint(F f) {
  for (int top = 0; top < H; top += ROWS) {
    frame->top = top;
    frame->fillScreen(BG);
    f();
    panel->drawRGBBitmap(xoff, top, frame->buf, W, ROWS);
  }
}

static void text(const String &s, int x, int y, int size, uint16_t col) {
  Adafruit_GFX &g = gfx();
  g.setTextWrap(false);
  g.setTextSize(size);
  g.setTextColor(col);
  g.setCursor(x, y);
  g.print(s);
}

static int widthOf(const String &s, int size) { return s.length() * 6 * size; }

static void centred(const String &s, int y, int size, uint16_t col) {
  text(s, max(0, (W - widthOf(s, size)) / 2), y, size, col);
}

// Up to `lines` centred lines, broken at spaces; the last one is cut with "..".
static int wrapped(const String &s, int y, int size, uint16_t col, int lines) {
  int per = (W - 8) / (6 * size);
  String rest = s;
  rest.trim();
  for (int i = 0; i < lines && rest.length(); i++) {
    String line;
    if ((int)rest.length() <= per) { line = rest; rest = ""; }
    else {
      int cut = rest.lastIndexOf(' ', per);
      if (cut <= 0) cut = per;
      line = rest.substring(0, cut);
      rest = rest.substring(cut);
      rest.trim();
      if (i == lines - 1 && rest.length()) line = line.substring(0, max(0, per - 2)) + "..";
    }
    centred(line, y, size, col);
    y += 8 * size + 4;
  }
  return y;
}

// ------------------------------------------------------------ the frame --
static void header() {
  Adafruit_GFX &g = gfx();
  uint16_t band = CARD;
  String word = "...";
  if (lockdown) { band = CRIMSON; word = "LOCKED"; }
  else if (bookingState == "in_use") { band = CRIMSON; word = "IN USE"; }
  else if (bookingState == "booked") { band = AMBER; word = "BOOKED"; }
  else if (bookingState == "free") { band = GREEN; word = "FREE"; }
  g.fillRect(0, 0, W, 60, band);
  centred("CAMPUS RESERVE", 8, 1, TEXT);
  centred(word, 26, 3, TEXT);

  String l1 = lockdown ? String("Contact staff") : statusLine1;
  String l2 = lockdown ? String("") : statusLine2;
  if ((int)l1.length() <= (W - 8) / 12) centred(l1, 70, 2, TEXT);
  else wrapped(l1, 70, 1, TEXT, 2);
  wrapped(l2, 92, 1, MUTED, 1);
}

static void messageBox(const String &l1, const String &l2, uint16_t border, const char *label) {
  Adafruit_GFX &g = gfx();
  g.fillRoundRect(4, 110, W - 8, 94, 8, CARD);
  g.drawRoundRect(4, 110, W - 8, 94, 8, border);
  int y = 120;
  if (label) { centred(label, y, 1, border); y += 14; }
  y = wrapped(l1, y, 2, TEXT, label ? 2 : 3);
  wrapped(l2, y + 2, 1, MUTED, 2);
}

static void middle(bool showMsg, bool remoteMsg, bool countdown, long s) {
  Adafruit_GFX &g = gfx();
  if (showMsg) { messageBox(msgLine1, msgLine2, TEXT, nullptr); return; }
  if (remoteMsg) { messageBox(remoteLine1, remoteLine2, BLUE, "FROM STAFF"); return; }
  if (countdown) {
    char buf[16];
    snprintf(buf, sizeof(buf), "%ld:%02ld", s / 60, s % 60);
    centred("ENDS IN", 114, 1, MUTED);
    centred(buf, 130, strlen(buf) > 4 ? 5 : 6, s <= 60 ? RED : AMBER);
    if (canExtend) centred(cfg.keypad ? "A = extend +30 min" : "Extend in the app", 188, 1, TEXT);
    return;
  }
  if (cfg.lock && unlocked) {
    centred("OPEN", 128, 5, GREEN);
    centred("Door unlocked", 178, 1, TEXT);
    return;
  }
  if (cfg.keypad) {
    centred(extendMode ? "Extend: enter code, #" : "Enter your code, #", 116, 1, MUTED);
    const int bw = 22, gap = 4, x0 = (W - (6 * bw + 5 * gap)) / 2;
    for (int i = 0; i < 6; i++) {
      int x = x0 + i * (bw + gap);
      bool typed = i < (int)code.length();
      g.fillRoundRect(x, 136, bw, 34, 4, typed ? CRIMSON : CARD);
      if (typed) g.fillCircle(x + bw / 2, 153, 4, TEXT);
    }
    centred("* clears", 182, 1, MUTED);
    return;
  }
  long left = minutesLeft(), next = minutesToNext();
  if (bookingState == "in_use" && left >= 0) {
    centred(String(left), 120, 6, TEXT);
    centred("min left", 176, 2, MUTED);
  } else if (next >= 0) {
    centred("NEXT BOOKING", 124, 1, MUTED);
    centred(next < 60 ? "in " + String(next) + " min" : "in " + String(next / 60) + " h " + String(next % 60) + " m", 142, 2, TEXT);
  } else {
    centred("Book in the app", 150, 1, MUTED);
  }
}

static void tiles() {
  Adafruit_GFX &g = gfx();
  struct Tile { String label, value; bool on; uint16_t colour; };
  Tile t[3];
  int n = 0;
  const String deg = "\xF8";                       // the degree sign (code page 437)
  if (cfg.lights) t[n++] = {"LIGHTS", lightsOn ? "ON" : "OFF", lightsOn, YELLOW};
  if (cfg.ac != AC_NONE)
    t[n++] = {"AIR-CON", acOn ? (cfg.ac == AC_IR ? String(cfg.acTemp) + deg : String("ON")) : String("OFF"), acOn, BLUE};
  if (cfg.temperature) {
    float c = roomTemperature();
    t[n++] = {"ROOM " + deg + "C", isnan(c) ? String("--") : String(c, 1), false, CARD};
  }
  if (!n) return;
  g.cp437(true);
  const int gap = 6, w = (W - 8 - (n - 1) * gap) / n, y = 214, h = 48;
  for (int i = 0; i < n; i++) {
    int x = 4 + i * (w + gap);
    uint16_t ink = t[i].on && t[i].colour == YELLOW ? BG : TEXT;
    g.fillRoundRect(x, y, w, h, 6, t[i].on ? t[i].colour : CARD);
    text(t[i].label, x + (w - widthOf(t[i].label, 1)) / 2, y + 8, 1, t[i].on ? ink : MUTED);
    int size = widthOf(t[i].value, 2) <= w - 4 ? 2 : 1;
    text(t[i].value, x + (w - widthOf(t[i].value, size)) / 2, y + 24, size, ink);
  }
  g.cp437(false);
}

static void presenceBar() {
  if (!cfg.presence) return;
  Adafruit_GFX &g = gfx();
  text("MOTION", 4, 274, 1, MUTED);
  const char *state = room == ROOM_OCCUPIED ? "someone in" : room == ROOM_WARNING ? "leaving?" : "empty";
  text(state, W - 4 - widthOf(state, 1), 274, 1, room == ROOM_EMPTY ? MUTED : TEXT);
  const int x = 4, y = 286, w = W - 8, h = 8;
  g.drawRect(x, y, w, h, EDGE);
  uint16_t col = room == ROOM_OCCUPIED ? GREEN : room == ROOM_WARNING ? AMBER : MUTED;
  g.fillRect(x + 1, y + 1, (int)(presence * (w - 2)), h - 2, col);
  g.drawFastVLine(x + (int)(TH_ON * w), y - 2, h + 4, TEXT);
  g.drawFastVLine(x + (int)(TH_OFF * w), y - 2, h + 4, MUTED);
}

static void footer(bool wifi, bool remote) {
  Adafruit_GFX &g = gfx();
  g.fillCircle(8, 310, 3, wifi ? GREEN : RED);
  text(wifi ? "Wi-Fi" : "No Wi-Fi", 15, 306, 1, MUTED);
  g.fillCircle(70, 310, 3, remote ? GREEN : EDGE);
  text("Remote", 77, 306, 1, MUTED);
  text("v" FW_VERSION, W - 4 - widthOf("v" FW_VERSION, 1), 306, 1, EDGE);
}

void tftDraw() {
  if (!panel || !frame) return;
  unsigned long now = millis();
  bool showMsg = now < msgUntil;
  long s = secsLeft();
  bool countdown = !showMsg && !lockdown && bookingState == "in_use" && s >= 0 && s <= COUNTDOWN_S;
  bool remoteMsg = !showMsg && !countdown && now < remoteMsgUntil;
  bool wifi = WiFi.status() == WL_CONNECTED, remote = mqtt.connected();
  float t = roomTemperature();

  // redraw only when what is shown changes
  char flags[48];
  snprintf(flags, sizeof(flags), "%d%d%d%d%d|%ld|%ld|%d|%d%d%d|%d|%d%d", (int)lockdown, (int)unlocked, (int)extendMode,
           (int)code.length(), (int)canExtend, minutesLeft(), minutesToNext(), isnan(t) ? -999 : (int)(t * 10),
           (int)lightsOn, (int)acOn, (int)room, (int)(presence * 40), (int)wifi, (int)remote);
  // what someone at the door is waiting for (keys, messages, the lock) shows at
  // once; the rest (motion bar, tiles, countdown) at most 4 times a second
  String urgent = String((int)lockdown) + (int)unlocked + (int)extendMode + (int)code.length() + "|" +
                  (showMsg ? msgLine1 + "|" + msgLine2 : String("")) + "|" + (remoteMsg ? remoteLine1 + "|" + remoteLine2 : String(""));
  String key = urgent + "|" + bookingState + "|" + statusLine1 + "|" + statusLine2 + "|" + (countdown ? String(s) : String("")) + "|" + flags;
  if (key == lastKey) return;
  if (urgent == lastUrgent && now - lastDrawAt < 250) return;
  lastKey = key;
  lastUrgent = urgent;
  lastDrawAt = now;

  paint([&] {
    header();
    middle(showMsg, remoteMsg, countdown, s);
    tiles();
    presenceBar();
    footer(wifi, remote);
  });
  if (firstFrame) {
    firstFrame = false;
    Serial.printf("Screen: room view drawn in %lu ms, %u KB memory left\n", millis() - now, ESP.getFreeHeap() / 1024);
  }
}

// Before the room's setup is in: connecting, the code to type in the app.
void tftDrawSetup(const String &line1, const String &line2, const String &big) {
  if (!panel || !frame) return;
  String key = "setup|" + line1 + "|" + line2 + "|" + big;
  if (key == lastKey) return;
  lastKey = key;
  lastUrgent = "";
  bool wifi = WiFi.status() == WL_CONNECTED;
  paint([&] {
    Adafruit_GFX &g = gfx();
    g.fillRect(0, 0, W, 40, CRIMSON);
    centred("CAMPUS RESERVE", 16, 1, TEXT);
    int y = wrapped(line1, 64, 2, TEXT, 3);
    wrapped(line2, y + 4, 1, MUTED, 3);
    if (big.length()) {
      g.fillRoundRect(6, 170, W - 12, 64, 8, CARD);
      g.drawRoundRect(6, 170, W - 12, 64, 8, CRIMSON);
      centred(big, 191, 3, TEXT);
    }
    footer(wifi, false);
  });
}
