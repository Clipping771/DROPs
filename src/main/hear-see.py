# Reads a film or a sound file for DROPs: the spoken words with their times, and pictures of a film on one sheet.
# uv runs it with faster-whisper, av and pillow, so nothing has to be installed by hand. Nothing leaves the computer.
import json, os, sys, time
import av

path, out, want, model = sys.argv[1], sys.argv[2], int(sys.argv[3]), sys.argv[4]
box = av.open(path)
seconds = float(box.duration or 0) / 1e6
say = {"seconds": round(seconds, 1), "lines": [], "language": "", "sheet": "", "times": [], "sound": bool(box.streams.audio)}
def show():
    print("DROPS:" + json.dumps(say, ensure_ascii=True), flush=True)
if box.streams.video and want:
    from PIL import Image, ImageDraw, ImageFont
    v = box.streams.video[0]
    v.thread_type = "AUTO"
    say["width"], say["height"] = v.codec_context.width, v.codec_context.height
    shots = []
    for i in range(want):
        at = seconds * (i + 0.5) / want if seconds else 0
        try:
            box.seek(int(at * 1e6), backward=True)
            last = None
            for f in box.decode(v):
                last = f
                if f.time is None or f.time >= at: break
            if last is not None: shots.append((last.time or at, last.to_image()))
        except Exception:
            pass
        if not seconds: break
    if shots:
        cols = 1 if len(shots) == 1 else 2 if len(shots) < 5 else 3 if len(shots) < 10 else 4
        w = 960 if cols == 1 else 1536 // cols
        h = round(w * shots[0][1].height / shots[0][1].width)
        sheet = Image.new("RGB", (cols * w, -(-len(shots) // cols) * h))
        pen, font = ImageDraw.Draw(sheet), ImageFont.load_default(18)
        for i, (t, im) in enumerate(shots):
            x, y = i % cols * w, i // cols * h
            sheet.paste(im.convert("RGB").resize((w, h)), (x, y))
            name = "%d:%02d" % (t // 60, t % 60)
            pen.rectangle([x, y, x + 14 + 10 * len(name), y + 26], fill="black")
            pen.text((x + 7, y + 3), name, fill="white", font=font)
            say["times"].append(round(t, 1))
        say["sheet"] = os.path.join(out, "sheet.jpg")
        sheet.save(say["sheet"], quality=82)
box.close()
show()
if say["sound"]:
    from faster_whisper import WhisperModel
    began = time.time()
    parts, info = WhisperModel(model, device="cpu", compute_type="int8").transcribe(path, vad_filter=True)
    say["language"] = info.language
    for p in parts:
        say["lines"].append([round(p.start), p.text.strip()])
        if time.time() - began > 240:
            say["until"] = round(p.end)
            break
    say["heard"] = True
    show()
