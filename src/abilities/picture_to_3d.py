# Picture to 3D of DROPs: one picture of one thing becomes a coloured 3D model (glb), on this computer, free (TripoSR, MIT).
# uv run --no-project --python 3.12 --with torch --with "transformers<4.50" --with omegaconf --with einops --with PyMCubes --with "rembg[cpu]" --with trimesh --with huggingface-hub --with "imageio[ffmpeg]" --with scipy --with networkx python picture_to_3d.py in.png out.glb [detail 128-256]
import sys, os, io, time, types, zipfile, urllib.request
import numpy as np, torch, mcubes, trimesh
began = time.time()
src, out, detail = sys.argv[1], sys.argv[2], int(sys.argv[3]) if len(sys.argv) > 3 else 192
SHA = '107cefdc244c39106fa830359024f6a2f1c78871'
home = os.path.join(os.path.expanduser('~'), '.cache', 'drops-triposr'); code = os.path.join(home, 'TripoSR-' + SHA)
if not os.path.isdir(code):
    os.makedirs(home, exist_ok=True); zipfile.ZipFile(io.BytesIO(urllib.request.urlopen('https://github.com/VAST-AI-Research/TripoSR/archive/' + SHA + '.zip', timeout=120).read())).extractall(home)
def cubes(level, iso): # stands in for a package that needs a compiler
    v, f = mcubes.marching_cubes(level.cpu().numpy(), iso); return torch.from_numpy(v.astype(np.float32))[:, [2, 1, 0]], torch.from_numpy(f.astype(np.int64))
m = types.ModuleType('torchmcubes'); m.marching_cubes = cubes; sys.modules['torchmcubes'] = m; sys.path.insert(0, code)
from PIL import Image
from rembg import remove, new_session
from tsr.system import TSR
from tsr.utils import resize_foreground
im = Image.open(src)
if im.mode != 'RGBA' or np.asarray(im)[:, :, 3].min() > 200: im = remove(im.convert('RGB'), session=new_session('isnet-general-use'))
alpha = np.asarray(im)[:, :, 3]
if (alpha > 128).mean() < .02: raise SystemExit('3D: no clear thing in this picture. Take one with a single whole object before a plain background.')
a = np.asarray(resize_foreground(im, .85)).astype(np.float32) / 255; im = Image.fromarray(((a[:, :, :3] * a[:, :, 3:] + (1 - a[:, :, 3:]) * .5) * 255).astype(np.uint8))
print('3D loading the model (the first time 1.7 GB are fetched)', flush=True)
net = TSR.from_pretrained('stabilityai/TripoSR', config_name='config.yaml', weight_name='model.ckpt'); net.renderer.set_chunk_size(8192)
print('3D working out the shape, 2 to 4 minutes', round(time.time() - began), flush=True)
with torch.no_grad(): mesh = net.extract_mesh(net([im], device='cpu'), True, resolution=detail)[0]
turn = trimesh.transformations.rotation_matrix; mesh.apply_transform(turn(-np.pi / 2, [1, 0, 0])); mesh.apply_transform(turn(np.pi / 2, [0, 1, 0]))
parts = mesh.split(only_watertight=False)
if len(parts) > 1: big = max(len(p.faces) for p in parts); mesh = trimesh.util.concatenate([p for p in parts if len(p.faces) > big * .02])
c = np.asarray(mesh.visual.vertex_colors).astype(np.float32); rgb = c[:, :3] / 255; lin = np.where(rgb <= .04045, rgb / 12.92, ((rgb + .055) / 1.055) ** 2.4) # glb wants linear colours
mesh.visual.vertex_colors = np.concatenate([(lin * 255).round(), c[:, 3:]], 1).astype(np.uint8)
mesh.apply_translation([-mesh.bounds.mean(0)[0], -mesh.bounds[0][1], -mesh.bounds.mean(0)[2]]); mesh.export(out)
print('3D wrote', out, len(mesh.faces), 'triangles in', round(time.time() - began), 's')
