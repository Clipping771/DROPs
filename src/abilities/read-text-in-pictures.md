---
title: read the text in pictures and scans (OCR)
words: ocr scan scanned receipt invoice photo text recognition picture
when: \bocr\b|\b(?:scan(?:ned|s)?|receipts?|invoice photos?|handwrit\w+)\b[^.\n]{0,40}\b(?:read|text|extract|data|excel)\b|\b(?:text|lekha|data)\b[^.\n]{0,30}\b(?:from|theke|in)\b[^.\n]{0,20}\b(?:images?|pictures?|photos?|chobi|scans?)\b
---
Free, on this computer: uv run --no-project --python 3.12 --with rapidocr --with onnxruntime python read.py picture.png
from rapidocr import RapidOCR; import sys
r = RapidOCR()(sys.argv[1]); [print(round(s, 2), t, [int(v) for v in b[0]]) for b, t, s in zip(r.boxes, r.txts, r.scores)]
It reads Latin letters, numbers and Chinese well. For Bangla, Hindi or Arabic letters use EasyOCR: --with easyocr, easyocr.Reader(['bn', 'en'], gpu=False).readtext(path) (a first download of about 100 MB).
One picture or two: read_file on it and read it yourself, then compare with the OCR. Many files: a script over all of them that writes one table (file, line, text, score). A scanned PDF: render pages with pypdfium2 (page.render(scale=2).to_pil()) and read those.
Numbers decide: compare sums (lines against total) and list every line with a score under 0.8 for the user. Never fill in what could not be read.
Check: open two of the pictures with read_file and compare them with your table, digit by digit.
