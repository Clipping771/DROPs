---
title: a game or page for several players at once over the network
words: multiplayer online players websocket server room lobby sync realtime netcode co-op
when: \b(?:multi-?player|co-?op|online (?:game|khela)|realtime (?:game|sync)|websockets?|game server|lobby|matchmaking)\b|\b(?:2|two|dui|friends?|bondhu)\b[^.\n]{0,20}\b(?:players?|jon)\b[^.\n]{0,20}\b(?:online|same time|eksathe)\b
not: \b(?:unity|unreal|roblox)\b
---
The server decides, players only send what they press. Node with the package ws (npm i ws):
const wss = new WebSocketServer({ server }); each connection gets an id and a body { x, z, input }; on message: const d = JSON.parse(m), keep only known fields and clamp them (Math.max(-1, Math.min(1, +d.x || 0))): a changed client that sends 99 must go no faster. In the test it did not.
setInterval(() => { step(1 / 20); for (const c of wss.clients) if (c.readyState === 1) c.send(JSON.stringify({ t: Date.now(), players })); }, 50);  rules, hits and points are worked out only here.
In the page: others are drawn 100 ms in the past, between the two states round that time, so they move smoothly; the own player moves at once with the same step function and is pulled softly to the server's place (at once when more than 2 m off).
Rooms: a Map from a 5-letter code to its players; empty rooms are deleted. Ping every 15 s and drop who does not answer. Limit: 30 messages a second and 2 KB each. Names are shown with textContent, never innerHTML. After a break the page connects again with the same id for 30 s.
In one house: open http://<address of this computer>:port on the phone (Windows asks once to allow it). Over the internet it needs a host that keeps WebSockets open.
Check with two pages at once (browser new_tab, or a script with two ws clients): one moves, the other sees it; one sends 99, speed stays; one leaves, it disappears; a third in another room sees nothing.
