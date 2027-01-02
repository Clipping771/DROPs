---
title: a small vector animation as Lottie file for web and apps
words: lottie rive animation json icon animated after effects micro loader tick
when: \blottie\b|\brive\b|\banimated (?:icon|logo)s?\b|\bafter effects\b
---
A Lottie file is JSON and can be written by a script (Python or Node), without After Effects. Write helpers, not the JSON by hand.
Frame: {"v":"5.7.0","fr":60,"ip":0,"op":90,"w":200,"h":200,"ddd":0,"assets":[],"layers":[...]}. Layers are drawn from the last to the first: what lies on top comes first.
Layer: {"ddd":0,"ind":1,"ty":4,"sr":1,"ks":{"o":,"r":,"p":,"a":,"s":},"ip":0,"op":90,"st":0,"bm":0,"shapes":[group]}. A fixed value: {"a":0,"k":v}. A moving one: {"a":1,"k":[{"t":0,"s":[0,0,100],"i":{"x":[.3],"y":[1]},"o":{"x":[.7],"y":[0]}},{"t":25,"s":[100,100,100]}]}; each value is a list, also a single number, and i and o stand on every key but the last.
Group: {"ty":"gr","it":[shape, trim, stroke or fill, transform]}; the transform {"ty":"tr","p","a","s","r","o"} must be the last in it. Shapes: el (p, s), rc (p, s, r), sh (k: {"c":closed,"v":points,"i":,"o":handles relative to the point}). Fill fl, stroke st (c, o, w, lc 2, lj 2); colours 0 to 1 with four numbers. Trim {"ty":"tm","s","e","o","m":1}: move e from 0 to 100 and a line draws itself.
Playing: lottie-web (npm i lottie-web; lottie.loadAnimation({ container, renderer: 'svg', loop, autoplay, path })), in Flutter the package lottie, in React lottie-react. With prefers-reduced-motion show the last frame.
An icon that only turns, pulses or draws itself needs no Lottie: SVG with CSS (stroke-dashoffset) is smaller. Rive files can only be made in Rive's own editor: say so; playing them works with @rive-app/canvas.
Check: a page with three containers, goToAndStop(frame, true) at the beginning, middle and end, one screenshot, and look: three different pictures, nothing cut off; totalFrames is what you planned; a loop has the same first and last frame.
