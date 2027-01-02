---
title: 3D work with Blender by script: cloth, water and smoke simulation, geometry nodes, film with a moving camera
words: blender bpy simulation cloth fluid smoke fire water geometry nodes animation camera render cinematic physics rigid body sculpt
when: \b(?:cloth|fluid|water|smoke|fire|rigid ?body|destruction|hair)\b[^.\n]{0,20}\b(?:sim\w*|physics)\b|\bgeometry nodes?\b|\b(?:3\s?-?d|blender|cinematic)\b[^.\n]{0,30}\b(?:video|animation|film|render|movie|cinematic)\b
not: \b(?:three\.?js|css|unity|unreal|website)\b
---
When Blender is connected (its tools are listed) work there. Otherwise without a window: "<Blender folder>/blender.exe" -b --factory-startup -P scene.py -- <output folder>  (Windows: look in C:/Program Files/Blender Foundation/*/blender.exe and take one that really holds blender.exe).
Begin with bpy.ops.wm.read_factory_settings(use_empty=True). Blender 5: engine names 'BLENDER_EEVEE', 'CYCLES', 'BLENDER_WORKBENCH'; actions are layered (action.fcurves is gone): set keys with keyframe_insert.
Cloth: collision modifier on the thing below ('COLLISION'), a grid of at least 40x40 above it with modifier 'CLOTH', settings.quality 6, point_cache.frame_end. Then go through the frames in order with scene.frame_set(f): a jump skips the simulation. Rigid bodies: bpy.ops.rigidbody.object_add(type='ACTIVE'), the floor 'PASSIVE'.
Water and smoke: bpy.ops.object.quick_liquid() / quick_smoke() with the source selected, domain resolution_max 64 first, cache_type 'ALL', bpy.ops.fluid.bake_all(); minutes, and gigabytes at 128 and more.
Geometry nodes: g = bpy.data.node_groups.new('n', 'GeometryNodeTree'); g.interface.new_socket('Geometry', in_out='INPUT', socket_type='NodeSocketGeometry') and the same as OUTPUT; nodes such as GeometryNodeDistributePointsOnFaces, GeometryNodeInstanceOnPoints, GeometryNodeJoinGeometry; object.modifiers.new('n', 'NODES').node_group = g.
Film: a camera with constraint TRACK_TO on an empty, keys on its place, 24 frames a second, samples 32, pictures as JPEG or PNG (never straight to a film: a crash would lose all), then into a film with ffmpeg, which comes through uv (--with imageio-ffmpeg, get_ffmpeg_exe()). On this kind of computer about 1 to 2 s a frame at 640x360 with EEVEE: say the time before a long render and make a short small one first.
Check by numbers and by eye: print what moved (the lowest point of the evaluated mesh at the first and last frame), count instances in depsgraph.object_instances, and read_file three frames: first, middle, last.
