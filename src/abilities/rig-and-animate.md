---
title: give a 3D person bones and let it walk, without doing it by hand
words: rig rigging skeleton bones armature animation walk run cycle character mixamo skinning weights motion
when: \b(?:rig|rigging|skeleton|armature|skinning|mocap|mixamo)\b|\b(?:walk|run|idle|jump|attack|dance)(?:ing)?\b[^.\n]{0,12}\b(?:cycle|animations?)\b|\b(?:animate|animation)\b[^.\n]{0,25}\b(?:character|person|model|human|manush)\b|\b(?:character|manush)\b[^.\n]{0,25}\b(?:animate|animation|hatabe|hatano)\b
not: \b(?:css|lottie|svg)\b
files: rig.py
---
First choice, if a ready person will do: the free packs of Quaternius and Kenney (CC0) come with bones and 20 and more movements: free_asset, or search_tools "free asset". A model without bones gets them by the script rig.py, which lies in .drops/kits of this project (DROPs put it there; do not rewrite it):
blender -b --factory-startup -P .drops/kits/rig.py -- in.glb out.glb
It wants one standing person, arms to the sides (T or A pose), looking along -y in Blender (+z in a glb). It measures the body, sets 13 bones at the proportions of a person, lets Blender work out the weights, and adds the movements idle, walk and run. It prints the height, how many points have no bone (must be 0) and writes pictures out_walk.png beside the model.
Own movements: turn bones about the axes of the body, not of the bone: m = bone.matrix_local.to_quaternion(); pose.rotation_quaternion = m.inverted() @ Quaternion(axis, angle) @ m; key with keyframe_insert; the last frame equals the first. One action for each movement, each on its own muted NLA track, so that the glb carries all.
In three.js: GLTFLoader gives animations; AnimationMixer, clipAction(THREE.AnimationClip.findByName(animations, 'walk')).play(); change with crossFadeTo(other, .2); speed: timeScale = metres per second / 1.4. Many of the same: SkeletonUtils.clone, never object.clone().
Check: read_file on the picture: knees bend backwards, arms go against the legs, no stretched skin at the shoulder and hip, feet on the ground. Bad weights: join loose parts and close the mesh (remesh modifier, voxel 0.02) and run it again.
