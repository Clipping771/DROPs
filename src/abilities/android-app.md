---
title: an Android app: made, built as an APK, run and tested on a phone without a window
words: android app apk play store emulator phone flutter kotlin mobile adb aab react native
when: \bandroid\b|\bapk\b|\bplay ?store\b|\bflutter\b|\b(?:mobile|phone) app\b
not: \b(?:responsive|web ?site)\b
---
Flutter for a new app, if flutter --version answers (an existing app keeps its own kind). flutter create --platforms=android,web --org com.name my_app ; code in lib/; flutter analyze; flutter test.
Java: Gradle wants 17 or newer. If java -version says 1.8, set JAVA_HOME to a JDK 17 for the command only.
flutter build apk --debug takes about 5 minutes the first time: start_process with wake true. File: build/app/outputs/flutter-apk/app-debug.apk. For people: flutter build apk --release (--split-per-abi), for the Play Store flutter build appbundle.
Run it without a window: <SDK>/emulator/emulator -list-avds, then start_process: emulator -avd NAME -no-window -no-audio -no-boot-anim -no-snapshot-save -port 5580 (SDK on Windows: %LOCALAPPDATA%/Android/Sdk). Wait until adb -s emulator-5580 shell getprop sys.boot_completed says 1. Always name the device with -s: the user's own phone may be connected, never install there unasked.
adb -s emulator-5580 install -r app.apk ; shell am start -W -n com.name.my_app/.MainActivity ; what is on screen with places: shell uiautomator dump /sdcard/u.xml and exec-out cat /sdcard/u.xml ; press: shell input tap X Y (middle of bounds) ; write: shell input text abc ; picture: exec-out screencap -p > a.png. Flutter draws itself: widgets show up there by their Semantics label.
Faults: logcat -d -b crash. Turn the phone (settings put system user_rotation 1), press back, send it to the background and return. At the end: adb -s emulator-5580 emu kill.
Store: the signing key (keytool) is made by the user and kept outside the project, key.properties in .gitignore; account, price and upload are the user's. iPhone apps need a Mac or a cloud Mac to build: say so; the same Flutter code serves both.
Check: the press changed what is on the screen (two dumps compared), no line in the crash log, and read_file on the picture.
