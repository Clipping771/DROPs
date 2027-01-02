---
title: login, sign-up and sessions that are safe
words: login signup signin auth authentication password session account user register oauth google role admin
when: \b(?:add|build|make|create|implement|need|want|chai|banao|lagbe|jog)\b[^.\n]{0,40}\b(?:log ?in|sign[- ]?(?:up|in)|auth(?:entication)?|user accounts?|registration)\b|\b(?:log ?in|sign[- ]?up|auth(?:entication)?|user accounts?)\b[^.\n]{0,25}\b(?:system|banao|chai|add|jog|feature|lagbe)\b
not: \b(?:fix|bug|broken|error|kaj kore na|unity|test the)\b
---
Do not write password storage yourself. Node (Express, Next, Hono...): npm i better-auth better-sqlite3. Python: Django's own accounts, or FastAPI with pwdlib[argon2] and sessions in the database.
auth.js: betterAuth({ database: new Database('app.db'), baseURL: process.env.APP_URL, secret: process.env.BETTER_AUTH_SECRET, emailAndPassword: { enabled: true, minPasswordLength: 10 } }); tables at the start: const { runMigrations } = await (await import('better-auth/db/migration')).getMigrations(auth.options); await runMigrations();
Express 5: app.all('/api/auth/{*any}', toNodeHandler(auth)) BEFORE app.use(express.json()), or sign-up hangs. toNodeHandler comes from 'better-auth/node'.
Who is it, on the server in every protected route: const s = await auth.api.getSession({ headers: new Headers(req.headers) }); if (!s) return res.status(401)... Rows belong to s.user.id: put it in every query. Hiding a button protects nothing.
In the page: fetch('/api/auth/sign-up/email', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, email, password }) }), then /sign-in/email and /sign-out.
The secret: make it with node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))" into .env, .env into .gitignore, never print it. Google login needs a client id from the user's own Google account.
Check with real requests: sign up 200, wrong password 401, protected route without cookie 401 and with cookie 200, the cookie is HttpOnly and SameSite, after sign-out the old cookie gives 401, user B cannot read a row of user A (404), and the password is not readable in the database.
