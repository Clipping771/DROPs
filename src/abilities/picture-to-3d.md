---
title: a 3D model from one picture, or from words, with colour
words: 3d model from image picture photo text generate glb mesh triposr trellis hunyuan
when: \b(?:image|picture|photo|chobi|text|lekha|drawing|sketch)\b[^.\n]{0,20}\b(?:to|theke|into|diye|as)\b[^.\n]{0,15}\b3\s?-?d\b|\b3\s?-?d\b[^.\n]{0,25}\b(?:from|out of|theke)\b[^.\n]{0,20}\b(?:images?|pictures?|photos?|text|chobi)\b|\b(?:generate|ai)\b[^.\n]{0,20}\b3\s?-?d models?\b
not: \b(?:css|parallax)\b
files: picture_to_3d.py model_views.py
---
The script picture_to_3d.py lies in .drops/kits (DROPs put it there; do not rewrite it). On this computer, free, without an account (TripoSR, MIT):
uv run --no-project --python 3.12 --with torch --with "transformers<4.50" --with omegaconf --with einops --with PyMCubes --with "rembg[cpu]" --with trimesh --with huggingface-hub --with "imageio[ffmpeg]" --with scipy --with networkx python .drops/kits/picture_to_3d.py in.png out.glb
Start it with start_process and wake true: the first time it fetches about 2 GB (say so to the user first), then 3 to 5 minutes a model. The result stands on the ground, looks along +z, is about 1 unit large (scale it to real metres) and carries its colours at the points, without textures.
The picture decides: one whole object, seen from the front and a little from above, plain background, nothing cut off. Good: vehicles, furniture, animals, toys, statues. Bad: thin wires, glass, whole scenes, faces of real people.
From words: a picture first. generate_image if it has a key; otherwise the free service: uv run --no-project --python 3.12 --with gradio_client python -c "from gradio_client import Client; import shutil; r = Client('black-forest-labs/FLUX.1-schnell').predict('a red vintage scooter, whole object, three quarter view, plain white background', api_name='/infer'); shutil.copy(r[0]['path'] if isinstance(r[0], dict) else r[0], 'in.png')". Look at it before you go on.
Better detail and textures: the online service microsoft/TRELLIS.2 (same gradio_client: /start_session, /preprocess_image, /generate_glb with decimation_target of at least 100000). Without the user's own free Hugging Face token it allows only a try or two a day; do not go round that limit. The picture leaves the computer: ask first.
For a game: too many triangles? Blender, modifier DECIMATE ratio 0.2. A person: recipe rig-and-animate gives it bones.
Check: blender -b --factory-startup -P .drops/kits/model_views.py -- out.glb views  prints size and triangles and writes views0.png to views3.png: read_file on them and compare with the picture from all sides.
