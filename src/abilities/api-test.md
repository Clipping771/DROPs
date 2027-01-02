---
title: test an API: every endpoint against its description, with hundreds of inputs nobody thought of
words: api test endpoint rest openapi swagger graphql schemathesis contract fuzz postman
when: \b(?:test|check|fuzz|verify|find bugs? in|try out)\b[^.\n]{0,30}\b(?:apis?|endpoints?|openapi|swagger|graphql)\b|\bapi\b[^.\n]{0,15}\b(?:tests?\b|testing|test koro|check koro|porikkha|jachai)
---
Only the server on this computer or a test server the user names: these requests create, change and delete. Never a live one. Start it with a database made for the test.
1. Find the description: openapi.json, openapi.yaml, /openapi.json (FastAPI), /swagger.json, /v3/api-docs (Spring), /graphql. None there: write openapi.yaml from the routes in the code: path, method, types with minimum, maximum, maxLength, required, and EVERY answer with its code and its shape. That file is half of the work and stays useful.
2. Run it (free, no account, needs uv; set PYTHONUTF8=1 on Windows):
   uvx --python 3.12 schemathesis run openapi.yaml --url http://127.0.0.1:3000 --max-examples 50 --seed 1 --no-color
   With a login: -H "Authorization: Bearer $TEST_TOKEN" (from the environment, never written into a file). One path: --include-path /items. GraphQL: give the address of /graphql.
   The same seed gives the same inputs: use it again after the fix.
3. Read each finding, it comes with a curl line that repeats it:
   Server error (500): always a fault of the server: an empty text, a huge number, a missing field nobody checked.
   Response violates schema: the server sends something else than promised, like "3" instead of 3.
   Undocumented status code: the description lacks it, or the server answers wrongly.
   Schema-valid request rejected: often the description is too wide: a number without maximum, a text without maxLength. Correct the side that is wrong, do not loosen the description to make it green.
   Unsupported method: a wrong method must get 405 with the header Allow.
4. What such a run cannot know, write as tests of the project (node:test with fetch, pytest with httpx, supertest): user A must not read or change what belongs to B (change the id in the path: 403 or 404); without a token 401; with an expired token 401; the same order sent twice makes one; create, read, change, delete, read gives 404; a page beyond the end is empty and no error.
5. For each fault: first the curl line as a test that fails, then the fix, then the test, then the whole run again.
Speed under many users is another thing: recipe load-test.
Check: the run ends with exit code 0 and "No issues found", with the number of cases; plant one fault (send a number as text) and see that it is found, then take it out again.
