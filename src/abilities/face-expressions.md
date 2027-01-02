---
title: a face for a 3D person: feelings, blinking, looking, and a mouth that speaks along
words: face facial expression smile blink lip sync lipsync mouth talk morph blendshape shape key viseme emotion
when: \b(?:facial|face|mukher?)\b[^.\n]{0,20}\b(?:expressions?|animations?|emotions?|rig|blend ?shapes?)\b|\blip[- ]?sync\w*\b|\b(?:blend ?shapes?|morph targets?|visemes?)\b|\b(?:character|npc|manush|avatar)\b[^.\n]{0,30}\b(?:smiles?|blinks?|hash(?:be|ano|i)|talks? with (?:its|his|her) mouth|chokher palok)\b
files: face.py
---
First look whether the model has expressions already: in three.js mesh.morphTargetDictionary, in Blender Object.data.shape_keys. Ready people with them: VRM files (three.js: @pixiv/three-vrm, vrm.expressionManager.setValue('happy', 1)); check the licence in the file.
A plain head without them gets a face by the script face.py in .drops/kits of this project (DROPs put it there; do not rewrite it), AFTER rig.py:
blender -b --factory-startup -P .drops/kits/face.py -- rigged.glb out.glb
It lays eyes, lids, brows and a mouth on the skin of the head, in the colour of the forehead, hangs them on the bone "head", and keeps the movements of the body. Expressions: smile sad angry surprised blinkL blinkR aa oh ee lookLeft lookRight lookUp lookDown. Eyes too high or low: a third number, 0 = chin, 1 = top of the head (usual 0.55).
It is a simple drawn face, right for games and cartoon people. A head with a modelled or painted face would get a second one: there make shape keys in Blender by hand (Object.shape_key_add, move the points around mouth and eyes), and say that this needs the eye of the user.
In three.js the face has several parts, set all of them:
const faces = []; gltf.scene.traverse((o) => { if (o.morphTargetDictionary) faces.push(o); });
const show = (name, v) => faces.forEach((f) => { const i = f.morphTargetDictionary[name]; if (i !== undefined) f.morphTargetInfluences[i] = v; });
Go to a new value softly: v += (goal - v) * (1 - Math.exp(-dt * 12)). Body movement and face work together: the mixer moves the bones, show() the face.
Alive: blink every 2 to 6 seconds for 0.15 s, both eyes; eyes wander a little; a feeling fades in over 0.3 s. Strength 0.6 looks more natural than 1.
Speaking along with a sound: const an = audioCtx.createAnalyser(); source.connect(an); each frame getFloatTimeDomainData, loudness = sqrt(mean of squares), goal of aa = min(1, loudness * 8); mix in oh and ee by turns every 0.12 s. Without a sound: one shape for each vowel of the text, 0.09 s a letter.
Check: read_file on out_face.png: eight faces (calm, smile, sad, angry, surprised, eyes shut, aa, oh): eyes on the head and not beside it ("points beside the head" must be 0), the mouth under the eyes. Then a picture of the page with smile = 1 and one with 0: they must differ.
