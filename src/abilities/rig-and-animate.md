---
title: give a 3D person bones and let it walk, without doing it by hand
words: wave jump sit kick bow pose moves rig rigging skeleton bones armature animation walk run cycle character mixamo skinning weights motion
when: \b(?:rig|rigging|skeleton|armature|skinning|mocap|mixamo)\b|\b(?:walk|run|idle|jump|attack|danc|wav|sit|kick|bow)(?:e|t?ing)?\b[^.\n]{0,12}\b(?:cycle|animations?)\b|\b(?:animate|animation)\b[^.\n]{0,25}\b(?:character|person|model|human|manush)\b|\b(?:character|manush)\b[^.\n]{0,25}\b(?:animate|animation|hatabe|hatano)\b
not: \b(?:css|lottie|svg)\b
files: rig.py
---
First choice, if a ready person will do: the free packs of Quaternius and Kenney (CC0) come with bones and 20 and more movements: free_asset, or search_tools "free asset". A model without bones gets them by the script rig.py, which lies in .drops/kits of this project (DROPs put it there; do not rewrite it):
blender -b --factory-startup -P .drops/kits/rig.py -- in.glb out.glb
It wants one standing person, arms to the sides (T or A pose), looking along -y in Blender (+z in a glb). It measures the body, sets 13 bones at the proportions of a person, lets Blender work out the weights, and adds the movements idle, walk and run. It prints the height, how many points have no bone (must be 0) and writes pictures out_walk.png beside the model.
Any other movement the user describes in words (wave, sit, dance, kick, bow, fall): write moves.json and give it as the third argument: -- in.glb out.glb moves.json. You write only key poses in degrees; the script keeps the joints inside what a body can, makes the changes soft, and holds the lowest point of the body on the ground.
{"wave":{"seconds":2,"keys":[{"t":0,"arm.R":{"side":95,"bend":70,"twist":90}},{"t":0.5,"arm.R":{"side":95,"bend":110,"twist":90}}]},
 "jump":{"seconds":1.2,"loop":false,"keys":[{"t":0},{"t":0.25,"leg":{"front":60,"bend":100},"arm":{"front":-40},"spine":{"lean":25}},{"t":0.45,"leg":{},"arm":{"front":160},"spine":{},"hips":{"up":0.1}},{"t":0.6,"hips":{"up":0.3}},{"t":0.8,"hips":{},"leg":{"front":50,"bend":80},"arm":{"front":60}},{"t":1,"leg":{},"arm":{}}]}}
t runs from 0 to 1. Everything 0 = standing with hanging arms. A joint that a key does not name stays as it was; {} puts it back to 0. "arm" and "leg" mean both sides, "arm.L" and "leg.R" one.
arm: front (up forwards, 90 = straight ahead, 180 = over the head), side (up sideways), bend (elbow), twist (where the forearm goes when bent: 0 forwards, 90 outwards or up, -90 across the chest). leg: front, side, bend (knee), foot (toes up). spine: lean (forwards), side, turn. head: nod, side, turn. hips: lean, side, turn of the whole body (lying on the back: lean -90), up (jump, in body heights), forward, left.
Good movements have a small preparation the other way first (crouch before a jump), arms against the legs, and a soft end: 4 to 8 keys.
In three.js: GLTFLoader gives animations; AnimationMixer, clipAction(THREE.AnimationClip.findByName(animations, 'walk')).play(); change with crossFadeTo(other, .2); speed: timeScale = metres per second / 1.4. Many of the same: SkeletonUtils.clone, never object.clone().
Expressions and a speaking mouth: recipe face-expressions, after this one.
Check: read_file on the picture of every movement (out_wave.png shows four key poses): is it what the user said? knees bend backwards, arms go against the legs, no stretched skin at the shoulder and hip, feet on the ground. Bad weights: join loose parts and close the mesh (remesh modifier, voxel 0.02) and run it again.
