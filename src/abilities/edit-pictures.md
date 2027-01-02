---
title: edit pictures: take the background away, make them larger and sharper, resize, turn a logo into a vector (SVG), convert many
words: image picture photo background remove transparent png svg vector logo trace resize crop convert watermark batch webp
when: \b(?:background|bg)\b[^.\n]{0,20}\b(?:remov\w*|delete|transparent|cut|muche|sori\w*|bad dao)\b|\b(?:remov\w*|erase|transparent)\b[^.\n]{0,20}\b(?:background|bg)\b|\b(?:vectori[sz]e|trace)\b|\b(?:png|jpe?g|logo|image|chobi)\b[^.\n]{0,20}\bto\b[^.\n]{0,8}\b(?:svg|vector)\b|\b(?:upscale\w*|enlarge|sharpen|super ?resolution|boro|porishkar)\b[^.\n]{0,20}\b(?:images?|photos?|pictures?|chobi)\b|\b(?:image|photo|picture|chobi)\b[^.\n]{0,15}\b(?:upscale\w*|boro kor\w*|porishkar|hd kor\w*|4k)\b|\b(?:resize|compress|convert|crop)\b[^.\n]{0,25}\b(?:images?|photos?|pictures?|chobi)\b
not: \bcss\b
---
All free and on this computer, in a small Python script run by uv (uv run --no-project --python 3.12 --with ... python edit.py). Write results to new files, never over the originals.
Background away: --with "rembg[cpu]" --with pillow: from rembg import remove, new_session; s = new_session('isnet-general-use'); remove(Image.open('in.jpg'), session=s).save('out.png')  (people: 'u2net_human_seg'; small and quick: 'u2netp')
Picture to SVG: --with vtracer: import vtracer; vtracer.convert_file('logo.png', 'logo.svg')  (flat logos only; c = vtracer.Config(); c.filter_speckle = 8; give c as third argument for fewer specks). A simple logo is better drawn by hand as SVG with few shapes.
Larger and sharper (4 times, on the graphics card, about 15 s for 256 to 1024 px): --with realesrgan-ncnn-py --with pillow: from realesrgan_ncnn_py import Realesrgan; Realesrgan(gpuid=0, model=4).process_pil(Image.open(p).convert("RGB")).save(out)  (gpuid -1: processor, slow). It invents detail: small writing and faces can come out wrong, look at them and say so.
Resize, crop, convert, turn by the camera's note: --with pillow: im = ImageOps.exif_transpose(Image.open(p)); im.thumbnail((1600, 1600), Image.LANCZOS); im.convert('RGB').save('out.webp', quality=82)
Check: read_file on the results and look. A cut-out: lay it on a loud colour (Image.new('RGBA', im.size, 'magenta')) to see leftovers at the edge. For many files look at three and print size before and after.
