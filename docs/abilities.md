# What DROPs can do beyond writing code

An ability is a recipe in `src/abilities/<name>.md`: what to take, the steps, the traps that were met and the check that proves the result. DROPs gives it by the words of a request, `search_tools` finds it, and when a model says "I cannot" without having looked, DROPs sends it back with the recipe. For what no recipe covers, `search_tools` asks the public lists (the MCP registry and npm).

"Tried" means that the commands of the recipe ran on the owner's computer (Windows 11, RTX 2050 with 4 GB) and the result was looked at. "By DROPs" means that a cheap model did a whole job with it in DROPs.

| Ability | Recipe | Tried (2027-01-02) | By DROPs |
|---|---|---|---|
| watch a video, hear sound (YouTube, page, file) | watch-video | a 20 minute film: all words and 24 pictures in 12 s; an mp4 with three spoken sentences: all right | yes, Agnes: ten points with the right times |
| work on the screen of the computer | tool `computer` | a real Windows program opened, read, clicked and filled, also with the real mouse; a click 0.38 s instead of 0.65, and it tells what it changed | not yet |
| the same on Linux (X11) | tool `computer` | a GTK program on Debian 12 with Openbox, 3 of 3: controls by name, mouse, Bangla typed, password and Delete refused, Esc and a moved mouse stop it, 0.16 s a click | not yet; no real desktop such as GNOME, no Wayland (it says so), Mac not at all |
| talk with DROPs, also in Bangla | microphone button, read-aloud button | a recorded order through the microphone of a real window: right, 30 to 35 s, no key. Answers aloud in Bangla with a free voice on this computer, 4 to 8 s; its words, heard by DROPs again, were all right. A spoken order is answered aloud (window test); not tried by a person in a whole conversation | |
| movement from words | recipe rig-and-animate, moves.json for rig.py | wave, jump, sit and the three ready ones measured and seen: joints in their limits, lowest point on the ground within 1 mm; running bent the elbow 47 instead of 83 degrees and floated 20 cm before | one test figure only; not by a small model yet |
| face: feelings, blink, speaking mouth | recipe face-expressions, face.py | 13 expressions on the test figure, seen in a three.js page together with waving | a drawn face for plain heads only |
| admin panel | recipe admin-panel, tested panel without packages | 401, 403, 400, 404, form token, log, search, script as a name | |
| test an API against its description | recipe api-test (Schemathesis) | two planted faults found, 123 cases of the right server pass | |
| use DROPs from the phone | Settings, General | a phone-sized browser against a real window with a made-up model: join by code, new chat, question, refused permission, stop, removal; 7 of 8 whole runs right, in the first one no answer came in 20 s (cause not known); no real phone yet. Off until switched on | |
| message during work is read at the next step | - | window test, failed before | |
| 3D game in the browser: walk, drive, traffic, enemies, missions, saving, sound, gamepad | game-3d-browser | numbers of the kit, a simulated gamepad (sticks, triggers, buttons, shaking), a small game at 60 frames a second | partly: walking, driving and traffic work, 53 frames a second |
| town with houses, cars, people, night | town kit | pictures at day, evening and night | yes, Agnes built it into an older game |
| 2D game | game-2d | map, jump and coins, played by a script | |
| game for several players | multiplayer-game | two players; one that cheats is held | |
| Godot | godot-game | a small game plays itself and counts three coins | |
| picture or words to a 3D model | picture-to-3d | words, picture, scooter seen from all sides, 6 minutes on this computer | |
| bones and movements for a person | rig-and-animate | a simple body with its arms slanting down: no point without a bone; idle, walk, run in the glb; a detailed person not tried | |
| cloth, water, smoke, geometry nodes, film | blender-without-window | cloth falls over a ball, 288 stones, a 20 picture film, water and smoke baked | |
| CAD (STEP) and 3D print | cad-and-3d-print | plate with four holes, volume equal after reading the STEP, closed mesh | |
| login and accounts | login-and-accounts | sign-up, wrong password 401, sign-out ends the session | |
| payments | take-payments | Stripe: a changed message is refused. bKash: written from its documents, not tried (needs a merchant) | |
| load test, page speed | load-test | Lighthouse ran; autocannon ran | |
| Android app | android-app | APK built, installed in an emulator, a press changed 0 to 1, no crash | |
| program for Windows with installer | windows-program | built, installed, started, uninstalled | |
| browser extension | browser-extension | loaded and read a page | |
| read text in pictures | read-text-in-pictures | English right; Bangla with one wrong letter of 20 | |
| voice from text | voice-from-text | Bangla mp3 | |
| edit pictures | edit-pictures | background away, logo to SVG, 256 to 1024 px in 15 s | |
| make a video | make-a-video | picture, voice and zoom to an mp4 | |
| large tables and charts | big-data-and-charts | 20 million rows in seconds | |
| train a model | train-a-model | handwritten digits 97.6 % | |
| chatbot over own documents | ask-own-documents | a Bangla question finds the English sentence | |
| Arduino and ESP32 | arduino | compiled for Uno and run in a simulator: LED, analog input, serial text and a button press; without the press nothing happens; no real board, ESP32 only as a recipe | |
| WordPress plugin, Shopify theme | wordpress | a plugin of our own shows its text in a real WordPress; the theme check of Shopify found all three planted faults without an account; no real shop | |
| VR and AR | vr-and-ar | simulated Quest 3: entered, took a box, moved it, let it go; AR: a thing put on the floor where the hand points; no real headset or phone | |
| mail from a program | send-email | one mail with a Bangla subject arrives in the test mailbox | |
| Lottie animation | lottie-animation | a tick that draws itself, three moments looked at | |
| database work | database-work | SQLite, and PostgreSQL 17, MySQL 8.4, MongoDB 8 with 200,000 rows: safe change, a wrong one taken back (not MongoDB), slow query 27 to 0.05 ms, 73 to 0.1 ms, 173 to 2 ms, backup read back | |
| music and sounds | music-and-sounds | 20 s loop, peak 0.89, no step at the seam; nobody has listened to it yet | |
| put online | put-it-online | container healthy, not root, ends cleanly on this computer; no host was used (needs an account) | |
| errors of a live site | errors-of-a-live-site | a minified error led to the right file and line; Sentry not tried (needs a token) | |
| Roblox | roblox-game | place file built, rules tested with Lune; not played in Roblox | |
| Figma | figma-design | not tried (needs a token), written from its documents | |

Not there yet: Unreal, songs with voices, work while the computer is off.
Needs something that only the owner has: a Mac (iPhone apps), store accounts, a merchant account, a certificate, a board for electronics.
