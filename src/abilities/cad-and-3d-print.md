---
title: a part in CAD (STEP) and a file for the 3D printer, checked
words: cad step stl 3mf print printer cadquery bracket enclosure gear mechanical part solid
when: \b(?:cad|step file|\.step|\.stl|\.3mf|3\s?-?d[- ]?print\w*|cadquery|openscad|enclosure|bracket|solidworks|fusion ?360)\b
---
Write the part as a Python script with CadQuery (solid CAD, millimetres, free) and run it with uv, which fetches everything: uv run --no-project --python 3.12 --with cadquery python part.py
import cadquery as cq
part = cq.Workplane('XY').box(80, 50, 10).edges('|Z').fillet(5).faces('>Z').workplane().rect(60, 30, forConstruction=True).vertices().cboreHole(4, 8, 3)
cq.exporters.export(part, 'part.step'); cq.exporters.export(part, 'part.stl')   # STEP for CAD programs, STL for the printer
Put the sizes as named numbers at the top, so they can be changed. Ask for a size only when it decides the part (a screw, a phone model). Walls at least 1.2 mm, holes for screws +0.3 mm, a flat side on the bed, overhangs under 45 degrees or a chamfer.
Check the file, not the script: uv run --no-project --python 3.12 --with trimesh --with manifold3d --with numpy --with networkx --with lxml python -c "import trimesh; m=trimesh.load('part.stl'); print(m.is_watertight, m.extents, m.volume, m.body_count)" : watertight must be True, the extents must be the sizes asked for. m.export('part.3mf') writes 3MF.
Look at it: cq.exporters.export(part, 'part.svg') draws it; open the svg in the browser and take a screenshot.
