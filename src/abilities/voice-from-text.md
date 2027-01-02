---
title: a spoken voice file from text, Bangla too
words: voice speech tts narration voiceover audio mp3 speak bangla
when: \b(?:text[- ]to[- ]speech|tts|voice ?-?overs?|narration)\b|\b(?:lekha|text|script)\b[^.\n]{0,30}\b(?:voice|speech|audio|awaz|kotha|mp3)\b|\b(?:make|generate|create|banao|toiri)\b[^.\n]{0,30}\b(?:voice|speech) ?(?:file|audio|mp3)?\b
not: \b(?:voice (?:chat|call|search|command)|speech recognition)\b
---
Good voices in over 70 languages without a key: uv run --no-project --python 3.12 --with edge-tts edge-tts --voice bn-BD-NabanitaNeural --text "..." --write-media out.mp3 --write-subtitles out.srt
Bangla: bn-BD-NabanitaNeural (woman), bn-BD-PradeepNeural (man). English: en-US-AriaNeural, en-US-GuyNeural. All: edge-tts --list-voices. Long text: --file text.txt. Speed: --rate=-10%.
The text goes to a Microsoft service that is not promised to stay: tell the user that, and for private text use the voice of Windows instead (PowerShell: Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; $s.SetOutputToWaveFile('out.wav'); $s.Speak('...'); $s.Dispose()).
Write Bangla in Bangla letters, numbers as words. Never make a voice pass for a real person.
Check: read_file on the file hears it: the words must be yours, the length plausible.
