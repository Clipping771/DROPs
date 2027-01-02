---
title: how many users an API or site stands: load test and speed
words: load test stress performance benchmark requests latency users concurrent autocannon k6 slow speed
when: \b(?:load|stress|performance)[- ]?test\w*\b|\b(?:concurrent|simultaneous) users\b|\b(?:how many|koto(?:jon| jon)?)\b[^.\n]{0,20}\b(?:users?|requests?|visitors?|lok)\b[^.\n]{0,30}\b(?:handle|nite|parbe|stand|take)\b|\bbenchmark\b[^.\n]{0,20}\b(?:api|server|site|endpoint)\b
---
Only against a server that the user runs or owns, first on localhost. Never against others: that is an attack.
npx -y autocannon -c 50 -d 15 --json http://localhost:3000/api/items > r.json ; then read requests.average, latency.p50, latency.p99, errors, timeouts, non2xx from it. POST: -m POST -H content-type=application/json -b '{"a":1}'.
Start the production build, not the dev server. Warm up for 5 s first. Go up in steps: 10, 50, 200 connections; the limit is where p99 jumps or errors begin. Test with as many rows in the database as in real life.
Find the reason before a repair: node --cpu-prof server.js (open the profile in the browser's tools), the database's explain query plan for the slowest query. Usual causes: a query in a loop, a missing index, no pool, large answers without pages or compression.
Page speed: npx -y lighthouse http://localhost:3000 --output=json --output-path=l.json --chrome-flags="--headless=new" --quiet.
Check: the same command before and after the repair, both numbers in the answer, with errors 0.
