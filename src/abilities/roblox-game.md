---
title: a Roblox game with Rojo and Luau, built and tested without Roblox Studio
words: roblox rojo luau lua studio leaderstats obby tycoon
when: \b(?:roblox|rojo|luau)\b
---
Files on the disk instead of in Studio: Rojo. Windows programs without installing, from the projects' own releases: gh api repos/rojo-rbx/rojo/releases/latest and repos/lune-org/lune/releases/latest, the asset with windows-x86_64, unzipped into tools/ (put it into .gitignore). Tell the user that you fetch them.
default.project.json: {"name":"Game","tree":{"$className":"DataModel","ServerScriptService":{"Game":{"$path":"src/server"}},"ReplicatedStorage":{"Shared":{"$path":"src/shared"}},"StarterPlayer":{"StarterPlayerScripts":{"Client":{"$path":"src/client"}}}}}. Parts of the world can stand in there with $className and $properties. src/server/init.server.luau is the script, other files are modules.
rojo build -o game.rbxl makes a file that Studio opens; rojo serve keeps an open Studio in step (the user installs the plugin with rojo plugin install).
Rules: the server decides everything; a RemoteEvent from a client is only a wish: check kind, size, distance, time since the last one. Points in a folder named leaderstats in the player. Saving: DataStoreService inside pcall, UpdateAsync, on PlayerRemoving and BindToClose, and never save over data that could not be loaded. Take away connections and tables of a player who leaves. task.wait, not wait.
Put the rules (points, prices, damage) into modules without services: then they can be tested without Roblox: lune run test.luau with require("./src/shared/Score") and assert.
The built file: local roblox = require("@lune/roblox"); roblox.deserializePlace(fs.readFile("game.rbxl")) and ask for its children: everything in its place?
What nobody can do outside Studio: play it. The user opens game.rbxl and presses F5; give a short list of what to try. Publishing and money are theirs.
Check: lune tests pass, build works, every path in the project file exists in the built file.
