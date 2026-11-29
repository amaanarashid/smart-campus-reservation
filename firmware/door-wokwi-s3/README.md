# S3 test bench (Wokwi)

For working on the ESP32-S3 firmware (colour screen, IR) in the simulator
before a change goes into the app's "Wokwi ESP32-S3" download. Same source as
`../door-wokwi`; only the circuit and the build differ.

1. In `../door-wokwi`: `pio run -e s3-test`
2. Open this folder (`firmware/door-wokwi-s3`) in VS Code, press F1, run
   **Wokwi: Start Simulator**.
3. First run only: the screen shows a 6-digit code. In the app, Admin, Smart
   room, Connect a room, **Already have a device showing a code?**, pick a
   room, type the code, keep the S3 door kit parts, Connect. The key is kept in
   `../door-wokwi/.device-secret-s3-test`, so later runs come up connected.

The circuit (`diagram.json`) is the S3 door kit, as the app draws it: colour
screen (Wokwi's ILI9341 standing in for the ST7789), keypad, servo lock, door
and occupants switches, PIR, LEDs, buzzer, IR LED (white) and IR receiver with
Wokwi's remote.

The serial log says what runs:

    Setup (saved, v3): lock=ok keypad=ok display(tft)=ok ...
    Screen: starting the colour TFT (SCK 12, MOSI 11, ...)
    Screen: colour TFT started, frame in memory, 180 KB memory left
    Screen: room view drawn in 40 ms, ...
    Memory: 170 KB free, lowest so far 160 KB      (every minute)

"start reason" on the first line: 1 power on, 3 restart, 4 crash, 5 interrupt
watchdog, 6 task watchdog.

When it works here, refresh the download: `pio run -e wokwi-s3`, commit
`public/firmware/wokwi-s3`.
