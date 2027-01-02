---
title: music and sound effects for a game, film or page
words: music soundtrack sound effects loop beat song audio compose bgm sfx
when: \b(?:music|soundtrack|bgm|sfx|sound ?effects?|background (?:music|sound)|gaan|beats?|jingle)\b[^.\n]{0,30}\b(?:make|add|create|generate|compose|banao|dao|lagao|jog|for|game)\b|\b(?:make|add|create|generate|compose|banao)\b[^.\n]{0,25}\b(?:music|soundtrack|sfx|sound ?effects?|jingle|beat)\b
not: \b(?:spotify|player app)\b
files: make_music.py
---
Three ways, from the quickest:
1. Finished sounds and music, CC0: free_asset with sounds (Kenney), or search_tools. Note the source in CREDITS. Most game effects are there.
2. Own music by script: make_music.py lies in .drops/kits (DROPs put it there). uv run --no-project --python 3.12 --with numpy python .drops/kits/make_music.py music.wav  gives 20 s with pad, plucked notes, bass and drums that runs in a circle without a click. Copy it into the project to change it: calm (70 bpm, minor, no drums), action (130 bpm, bass on every half beat), menu (pad and plucks only). Make two or three that share the speed and the chords, play them at the same time and turn them up and down by what happens in the game: that sounds composed.
3. In a browser game without files: Web Audio. One AudioContext, started by the first click or key. Shot: noise with a fast fall and a low pass; coin: two sine notes, 988 then 1319 Hz; jump: a tone going from 300 to 600 Hz in 0.12 s; engine: saw tooth, pitch by speed; step: short noise at 200 to 800 Hz, each a little different. Everything through one gain for the volume and a DynamicsCompressor.
Songs with voices by AI: only with a service or a large graphics card of the user; free models differ in their licence (MusicGen: not for selling; ACE-Step: free to use). Say so before you choose.
Smaller files (ffmpeg without installing: uv run --no-project --python 3.12 --with imageio-ffmpeg python -c "import imageio_ffmpeg as f; print(f.get_ffmpeg_exe())" prints its path): ffmpeg -i music.wav -c:a libvorbis -q:a 4 music.ogg; for Safari also .m4a.
In the game: volume and mute in the settings, kept after a reload; silent when the page is hidden; at most 8 voices of one kind at once.
Check in numbers: peak below 1, mean loudness about -16 dB (ffmpeg -i f -af volumedetect -f null -), step between the last and first sample below 0.02; in the game AudioContext.state is "running" after the first click. You do not hear it yourself: ask the user whether they like it.
