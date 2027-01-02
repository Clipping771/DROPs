---
title: a 2D game: pixel figures, maps, jumping, coins, levels
words: 2d game sprite pixel art tilemap platformer phaser level jump arcade puzzle top-down
when: \b2\s?-?d\b[^.\n]{0,30}\b(?:games?|khela|platformer)\b|\b(?:platformer|pixel ?art|side ?scroller|sprite ?sheet|tile ?map|top-?down|tower defen[cs]e|endless runner)\b|\b(?:mario|flappy|snake|tetris|pac-?man|breakout|space invaders)\b
not: \b(?:unity|godot|unreal|3\s?-?d)\b
---
In the browser: Phaser (npm i phaser, or phaser.min.js copied beside the page). One file for each scene: Boot, Menu, Play, Over. Small things like snake or breakout need only a canvas.
Config: type Phaser.AUTO, pixelArt true, scale { mode: Phaser.Scale.FIT, autoCenter: Phaser.Scale.CENTER_BOTH }, physics { default: 'arcade', arcade: { gravity: { y: 1000 } } }.
Own pixel figures without files: rows of letters and a palette, e.g. ['..rr..', '.rrrr.'] with { r: 0xd8342c }; for each letter g.fillRect(x * 3, y * 3, 3, 3), then g.generateTexture(name, w * 3, h * 3) with g = this.make.graphics(). Two or three rows of letters make a walk. Finished figures, maps and sounds: free_asset (Kenney, CC0).
Map: this.make.tilemap({ data, tileWidth: 24, tileHeight: 24 }), map.createLayer(0, map.addTilesetImage('tile'), 0, 0), layer.setCollision(...), physics.add.collider(man, layer). camera.setBounds(...).startFollow(man, true, .1, .1).
What makes it feel good: 0.1 s in which a jump still counts after the edge, a jump pressed 0.1 s too early still counts, a short press jumps lower (on release velocity.y *= .5), squash on landing, a sound for everything, a short shake on a hit. Levels are data, not code: each must be solvable, jumps not wider than speed x air time.
Keys and touch buttons; pause when the page is hidden; best score in localStorage.
Check by playing: window.game1 = the scene; browser play: hold ArrowRight 1.5 s, the figure moved; ArrowUp, y got smaller; a coin counted; fall into a hole, start again; finish level 1. Then a screenshot: figure, ground and coins to be seen.
