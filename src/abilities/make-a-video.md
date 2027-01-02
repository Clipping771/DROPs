---
title: make or cut a video: pictures, text, voice, music, effects, GIF
words: video film clip edit cut trim merge subtitles slideshow mp4 gif ffmpeg reel short render
when: \b(?:make|create|edit|cut|trim|merge|join|convert|compress|render|add|banao|baniye|kete|jora)\b[^.\n]{0,40}\b(?:videos?|mp4|reels?|shorts|slideshow|gif)\b|\b(?:videos?|mp4|reel|slideshow)\b[^.\n]{0,25}\b(?:banao|baniye|edit|cut|trim|merge|koro|kato)\b|\bffmpeg\b|\b(?:cut|trim|merge|join|convert)\b[^\n]{0,40}\.(?:mp4|mov|mkv|webm|avi)\b
not: \b(?:video ?player|youtube clone|blender|upload)\b
---
ffmpeg comes through uv, nothing to install: uv run --no-project --python 3.12 --with imageio-ffmpeg python make.py, and in it: import imageio_ffmpeg, subprocess; FF = imageio_ffmpeg.get_ffmpeg_exe(); subprocess.run([FF, '-y', ...], check=True)
A moving, designed video (title, chart, product): draw it as an HTML page whose state depends only on window.seek(t); open it in the browser at 1920x1080, save a frame per step with a Playwright script, then '-framerate','30','-i','f%04d.png'. Steady at every speed of the computer.
Pictures with voice and slow zoom: '-loop','1','-i','a.png','-i','voice.mp3','-shortest','-vf',"zoompan=z='1+0.0008*on':d=1:s=1920x1080:fps=30"
Cut: '-ss','12','-to','30','-i','in.mp4'  join: a list file with lines file 'a.mp4' and '-f','concat','-safe','0','-i','list.txt'  subtitles burned in: '-vf','subtitles=out.srt'  music under a voice: '-filter_complex','[1:a]volume=0.15[m];[0:a][m]amix=inputs=2:duration=first'  GIF: '-vf','fps=12,scale=640:-1:flags=lanczos,split[a][b];[a]palettegen[p];[b][p]paletteuse'
Always end with '-c:v','libx264','-pix_fmt','yuv420p','-crf','20','-c:a','aac','-movflags','+faststart' so that phones play it. Phones: 1080x1920. Music only if it is free to use or from the user.
Check: read_file on the finished mp4: you see its pictures and hear its words; length and size must fit.
