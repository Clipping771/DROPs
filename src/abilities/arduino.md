---
title: programs for Arduino, ESP32 and other boards, compiled and uploaded
words: arduino esp32 esp8266 microcontroller sensor led firmware electronics circuit platformio robot iot
when: \b(?:arduino|esp-?32|esp-?8266|microcontroller|platformio|raspberry pi pico|atmega\w*|nodemcu)\b
---
PlatformIO compiles for over 1000 boards and comes through uv, nothing to install: uvx --python 3.12 platformio run
platformio.ini: [env:uno] platform = atmelavr, board = uno, framework = arduino   (ESP32: platform = espressif32, board = esp32dev; each on its own line). Code in src/main.cpp beginning with #include <Arduino.h>. Libraries: lib_deps = adafruit/DHT sensor library. The first run fetches the compiler: about a minute for Uno, several for ESP32.
Write without delay() when more than one thing happens: if (millis() - last >= 500) { last += 500; ... }. Uno has 2 KB of memory: F("text"), no String in loops. ESP32 pins take 3.3 V only. An LED needs 220 ohm, a motor its own supply, a transistor and a diode: never from a pin.
Give the wiring as a table (part, its pin, pin of the board) and the list of parts. Logic that can be tested apart (a state machine, a formula) goes in a header without Arduino.h and is tested on this computer: platformio test -e native.
Upload only when the user has the board connected and agrees: uvx --python 3.12 platformio device list, then run -t upload, then device monitor -b 9600.
Check: the compile ends with SUCCESS, and RAM and Flash are under 80 %. Without a board say plainly that it was compiled, not run.
