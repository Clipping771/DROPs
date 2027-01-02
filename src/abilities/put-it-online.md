---
title: put a web site, an app or a game online, with server, check and way back
words: deploy hosting host online vercel netlify cloudflare docker vps server itch steam publish domain ci
when: \b(?:deploy\w*|hosting|host kor\w*|go live|live kor\w*|online e (?:dao|dibo|tolo)|put (?:it )?online|vps|docker ?file|containeri[sz]e|itch\.?io|steam|domain)\b
not: \b(?:steam (?:engine|sim)|steamed|web ?hosting price)\b
---
Ask only what you cannot know: where (an account the user has) and whether now. Publishing is theirs to allow each time; prepare all before.
Which place: pages without own server: Cloudflare Pages, Netlify, GitHub Pages (free). Next.js: Vercel. Own server with a database: a container on Render, Fly or a VPS. Browser game: itch.io. The sign-in (npx wrangler login, npx vercel login, npx netlify-cli login) opens the user's browser; they do it, you never ask for a password.
Before: a production build on this computer, served and used there; no secrets in the built files (grep for key, secret, token); .env only as settings of the host; 404 page; paths that also work below a folder.
Container: a slim or finished image with a fixed version, WORKDIR, packages first and then the code, COPY --chown, USER that is not root, HEALTHCHECK on /health, .dockerignore with node_modules, .env and .git. The program reads PORT, listens on 0.0.0.0 and ends by itself on SIGTERM.
Try it as it will run: docker run -d --name try --read-only --memory 300m --cap-drop ALL --security-opt no-new-privileges -p 127.0.0.1:8170:8080 image ; docker inspect -f '{{.State.Health.Status}}' try must say healthy; use the page; docker stop must take under 2 s; then docker rm and docker rmi your own by name.
VPS: compose file with restart: unless-stopped, Caddy in front (two lines give https), only ports 22, 80, 443 open, ssh by key, a daily backup of the database that was once restored.
Way back: keep the version before (image tag, or the host's own rollback) and write the one command for it. Database changes must also fit the old version.
Automatic: a GitHub Action that tests, builds and then publishes from main only, secrets in the repository's settings.
itch.io: zip with index.html at its root, relative paths, below 1000 files; upload by the user or butler push folder user/game:html5. Steam: fee, store page and review by the user; steamcmd uploads the build.
Check after: open the real address: status 200, https, one whole path of a user, headers, and the picture on a phone width.
