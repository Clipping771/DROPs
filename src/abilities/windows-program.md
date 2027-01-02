---
title: a program for Windows with an installer (.exe), installed and started once
words: windows exe installer desktop program setup electron nsis pyinstaller msi package
when: \b(?:windows|desktop)\b[^.\n]{0,25}\b(?:installer|program|software|app|setup)\b|\b(?:installer|setup\.exe|\.exe|exe file|msi|pyinstaller|nsis)\b
not: \b(?:install (?:the )?package|uninstall)\b
---
Web pages as a program: Electron. npm i -D electron electron-builder; package.json needs name, version, author, description, main, and "build": {"appId": "com.name.app", "files": ["main.js", "app/**"], "win": {"target": "nsis", "icon": "icon.ico"}, "nsis": {"oneClick": false, "perMachine": false}}. Without "files" logs and notes of the project land in the program.
main.js: contextIsolation true, nodeIntegration false, sandbox true, a preload that exposes few named functions. Own data in app.getPath('userData'), never beside the program.
Installer: npx electron-builder --win nsis --publish never  (about 100 MB, two minutes the first time). icon.ico holds 256 px.
A Python program: uv run --no-project --python 3.12 --with pyinstaller --with <its packages> pyinstaller --onefile --windowed main.py. One small tool without window: Node has node --build-sea, Go and Rust make one file by themselves.
It is unsigned: Windows SmartScreen warns whoever downloads it. Say that; a certificate costs money and is the user's to buy. Never tell people to switch the protection off.
Check what was built, not the source, in PowerShell: $env:APP_CHECK='1'; $p = Start-Process 'dist\win-unpacked\NAME.exe' -PassThru -Wait; $p.ExitCode  where main.js, when APP_CHECK is set, loads its page hidden, writes a line to a file and quits with 0. Do not use an argument called --check, --test or --eval: the packed program takes it for an option of Node and ends at once with 1 although everything worked before packing.
Then install silently into an empty folder: Start-Process 'dist\NAME Setup 1.0.0.exe' -ArgumentList '/S','/D=C:\full\path\try' -Wait, start it there, uninstall with the Uninstall program and /S.
