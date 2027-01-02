# What DROPs can do beyond writing code

An ability is a recipe in `src/abilities/<name>.md`: what to take, the steps, the traps that were met and the check that proves the result. DROPs gives it by the words of a request, `search_tools` finds it, and when a model says "I cannot" without having looked, DROPs sends it back with the recipe. For what no recipe covers, `search_tools` asks the public lists (the MCP registry and npm).

"Tried" means that the commands of the recipe ran on the owner's computer (Windows 11, RTX 2050 with 4 GB) and the result was looked at. "By DROPs" means that a cheap model did a whole job with it in DROPs.

| Ability | Recipe | Tried (2027-01-02) | By DROPs |
|---|---|---|---|
| watch a video, hear sound (YouTube, page, file) | watch-video | a 20 minute film: all words and 24 pictures in 12 s; an mp4 with three spoken sentences: all right | yes, Agnes: ten points with the right times |
| work on the screen of the computer | tool `computer` | the switch in Settings; small models get it when the request needs it | not yet |
| message during work is read at the next step | - | window test, failed before | |
| 3D game in the browser: walk, drive, traffic, enemies, missions, saving, sound, gamepad | game-3d-browser | numbers of the kit, a small game at 60 frames a second | running |
| town with houses, cars, people, night | town kit | pictures at day, evening and night | running |
| 2D game | game-2d | map, jump and coins, played by a script | |
| game for several players | multiplayer-game | two players; one that cheats is held | |
| Godot | godot-game | a small game plays itself and counts three coins | |
| picture or words to a 3D model | picture-to-3d | words, picture, scooter seen from all sides | |
| bones and movements for a person | rig-and-animate | arms in T and A pose; idle, walk, run in the glb | |
| cloth, water, smoke, geometry nodes, film | blender-without-window | cloth falls over a ball, 288 stones, a 20 picture film, water and smoke baked | |
| CAD (STEP) and 3D print | cad-and-3d-print | plate with four holes, volume equal after reading the STEP, closed mesh | |
| login and accounts | login-and-accounts | sign-up, wrong password 401, sign-out ends the session | |
| payments | take-payments | Stripe: a changed message is refused. bKash: written from its documents, not tried (needs a merchant) | |
| load test, page speed | load-test | Lighthouse ran; autocannon ran | |
| Android app | android-app | tests, APK built; run in an emulator | |
| program for Windows with installer | windows-program | built, installed, started, uninstalled | |
| browser extension | browser-extension | loaded and read a page | |
| read text in pictures | read-text-in-pictures | English right; Bangla with one wrong letter of 20 | |
| voice from text | voice-from-text | Bangla mp3 | |
| edit pictures | edit-pictures | background away | |
| make a video | make-a-video | picture, voice and zoom to an mp4 | |
| large tables and charts | big-data-and-charts | 20 million rows in seconds | |
| train a model | train-a-model | handwritten digits 97.6 % | |
| chatbot over own documents | ask-own-documents | a Bangla question finds the English sentence | |
| Arduino and ESP32 | arduino | compiled for Uno; no board here | |

Not there yet: VR, Roblox, Unreal, WordPress, Figma, mail, hosting, errors of a live site, database view, making music, faces, control from the phone, talking, work while the computer is off.
Needs something that only the owner has: a Mac (iPhone apps), store accounts, a merchant account, a certificate, a board for electronics.
