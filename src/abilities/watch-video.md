---
title: watch a video and hear what is said in it (YouTube, a page, a file)
words: youtube video film movie clip audio sound podcast transcript subtitles listen watch hear speech recording
when: \bfilmlink\b|\b(?:watch|see|summari[sz]e|transcri(?:be|pt)|explain|dekho|dekhe|dekh|bujhe|shuno)\b[^.\n]{0,30}\b(?:video|film|clip|audio|podcast|recording)\b|\b(?:video|film|clip|audio|podcast|recording|gaan)\b[^.\n]{0,25}\b(?:dekho|dekhe|dekh|bujhe|shuno|shune|summary|transcript|ki bole)\b|\.(?:mp4|mov|mkv|webm|mp3|wav|m4a|ogg)\b
not: \b(?:video ?player|upload|<video)\b
---
You CAN watch videos and hear sound here. Never answer that you cannot, and do not ask the user to describe it.
A link: browser {action: "open", url}, then browser {action: "watch"} without a target: you get every spoken sentence with its time and pictures from the whole length. Closer look at one part: browser {action: "watch", target: "12:30-13:00"}.
A file in the project (mp4, mov, mkv, webm, mp3, wav, m4a): read_file on it: you get the words and a sheet of pictures. The first time takes a minute or two, because the free listener is fetched.
Then do what was asked: use the words AND the pictures, name the times. Asked to build the same as in the video: first list what it shows and how it works, then build that.
Check: your answer names things from the middle and the end of the video, not only its title.
