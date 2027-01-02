---
title: a VR or AR scene in the browser for Quest and phones, tested with a simulated headset
words: vr ar webxr quest headset virtual reality augmented controllers hand
when: \b(?:vr|webxr|mixed reality|virtual reality|augmented reality|oculus|meta quest|quest [23]|vr headset)\b|\bar (?:app|scene|filter|game|view|viewer|experience)\b
---
three.js: renderer.xr.enabled = true; document.body.append(VRButton.createButton(renderer)) (ARButton with { requiredFeatures: ['hit-test'] } for AR: scene.background = null); the loop only by renderer.setAnimationLoop. Everything in metres, floor at y 0, eyes at about 1.6.
AR floor: ARButton sets the zero point to the head, so y 0 floats at eye height and things land in the air or behind the user. Put it on the floor: renderer.xr.addEventListener('sessionstart', async () => renderer.xr.setReferenceSpace(await renderer.xr.getSession().requestReferenceSpace('local-floor'))), with 'local-floor' among optionalFeatures. Real surfaces come from hit-test; when there is none, use where the ray of the hand meets y 0.
Hands: renderer.xr.getController(0) and (1), both, because which is left is not fixed; XRControllerModelFactory shows them; events selectstart, selectend, squeezestart. Take a thing: when it is nearer than 0.3 m, controller.attach(thing); let go: scene.attach(thing).
Moving: teleport by a ray to the floor, or snap turns of 30 degrees. Never move or shake the camera by yourself: people get sick. 72 frames a second and more: below 150 draw calls, no post effects, renderer.xr.setFoveation(1).
Real devices need https (localhost is allowed). For a Quest or a phone in the same house: a https tunnel or vite with @vitejs/plugin-basic-ssl; starting a tunnel puts the page on the internet: ask first.
iPhone: Safari has no WebXR AR. Show a usdz there: <a rel="ar" href="model.usdz"><img></a>, or <model-viewer ar src ios-src>.
Test without a headset: npm i -D iwer. Before three.js starts: import { XRDevice, metaQuest3 } from 'iwer'; const d = new XRDevice(metaQuest3); d.installRuntime({ forceInstall: true }) (without forceInstall the browser's own empty WebXR stays and the button says VR NOT SUPPORTED); window.dev = d; only when the address has ?sim.
Then with the browser tool: click ENTER VR, and in steps: run Object.values(dev.controllers).forEach(c => { c.position.set(.2, 1.3, -.55); c.updateButtonValue('trigger', 1) }).
Check in numbers: renderer.xr.isPresenting is true, the thing is held after the trigger, has moved with the hand and stays after letting go. AR: getSession().environmentBlendMode is 'alpha-blend', and a hand at 1.4 m pointing 45 degrees down puts the thing 1.4 m in front at floor height. Comfort and sharpness only a person with a headset can judge: say so.
