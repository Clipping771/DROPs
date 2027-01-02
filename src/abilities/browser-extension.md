---
title: an extension for Chrome, Edge or Firefox, loaded and tested
words: browser extension chrome edge firefox plugin addon manifest popup content script
when: \b(?:chrome|edge|firefox|browser)\b[^.\n]{0,15}\b(?:extensions?|add-?ons?|plugins?)\b|\bextension\b[^.\n]{0,20}\b(?:chrome|browser|banao)\b|\bmanifest v3\b
not: \bvs ?code\b
---
Manifest V3: manifest.json with manifest_version 3, name, version, action.default_popup, permissions as few as possible ("storage", "activeTab" before "tabs"), content_scripts { matches, js }, background { service_worker }, icons 16, 48, 128.
No script inside HTML, no code from the net. The service worker sleeps after 30 s: keep state in chrome.storage.local, timers with chrome.alarms. Register listeners at the top level. A popup talks to the page with chrome.tabs.sendMessage; return true in the listener when the answer comes later. Text from pages goes in with textContent. The page's own variables are out of reach: world: 'MAIN' if they are needed.
Check it really running, with a Playwright script (npm i -D playwright-core, in a folder outside the extension):
const c = await chromium.launchPersistentContext(emptyFolder, { channel: 'chromium', headless: true, args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`] });  (Chrome and Edge themselves no longer take --load-extension; get the browser with npx playwright install chromium)
Open a page that it works on and read what it changed. The popup: id = c.serviceWorkers()[0].url().split('/')[2] (needs a background worker), then open chrome-extension://<id>/popup.html.
For the user: chrome://extensions, Developer mode, Load unpacked, choose the folder. For the store: a zip of the folder; the account and the upload are the user's.
