---
title: edit pictures: take the background away, resize, turn a logo into a vector (SVG), convert many
words: image picture photo background remove transparent png svg vector logo trace resize crop convert watermark batch webp
when: \b(?:background|bg)\b[^.\n]{0,20}\b(?:remov\w*|delete|transparent|cut|muche|sori\w*|bad dao)\b|\b(?:remov\w*|erase|transparent)\b[^.\n]{0,20}\b(?:background|bg)\b|\b(?:vectori[sz]e|trace)\b|\b(?:png|jpe?g|logo|image|chobi)\b[^.\n]{0,20}\bto\b[^.\n]{0,8}\b(?:svg|vector)\b|\b(?:resize|compress|convert|crop)\b[^.\n]{0,25}\b(?:images?|photos?|pictures?|chobi)\b
not: \bcss\b
---
All free and on this computer, in a small Python script run by uv (uv run --no-project --python 3.12 --with ... python edit.py). Write results to new files, never over the originals.
Background away: --with "rembg[cpu]" --with pillow: from rembg import remove, new_session; s = new_session('isnet-general-use'); remove(Image.open('in.jpg'), session=s).save('out.png')  (people: 'u2net_human_seg'; small and quick: 'u2netp')
Picture to SVG: --with vtracer: import vtracer; vtracer.convert_file('logo.png', 'logo.svg')  (flat logos only; c = vtracer.Config(); c.filter_speckle = 8; give c as third argument for fewer specks). A simple logo is better drawn by hand as SVG with few shapes.
Resize, crop, convert, turn by the camera's note: --with pillow: im = ImageOps.exif_transpose(Image.open(p)); im.thumbnail((1600, 1600), Image.LANCZOS); im.convert('RGB').save('out.webp', quality=82)
Check: read_file on the results and look. A cut-out: lay it on a loud colour (Image.new('RGBA', im.size, 'magenta')) to see leftovers at the edge. For many files look at three and print size before and after.
