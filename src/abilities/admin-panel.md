---
title: an admin panel: look at and change the data of a product, with login, roles and a log
words: admin panel dashboard back office backoffice crud manage orders users roles audit log
when: \b(?:make|build|create|add|need|want|banao|banaw|baniye|lagbe|chai)\b[^.\n]{0,40}\b(?:admin (?:panel|dashboard|page|area)|back ?-?office)\b|\b(?:admin (?:panel|dashboard|page|area)|back ?-?office)\b[^.\n]{0,25}\b(?:banao|banaw|baniye|toiri|lagbe|chai|add koro)\b
files: admin_panel.mjs, admin_panel.test.mjs
---
Look first: which framework, which database, and is there a login already? Use those. Do not add a second login or a second database.
The project has a framework of its own: React: react-admin or Refine on its API; Django: its own admin (admin.site.register); Laravel: Filament; Rails: Avo or ActiveAdmin; Next.js: pages under /admin with the session it already has. Do not write by hand what these bring.
The project is small or has nothing: .drops/kits/admin_panel.mjs is a tested panel on Node 22.5 or newer without packages (login, two roles, search, pages of 50, log). Copy it into the project with its test, change the table "orders" and the columns, run node --no-warnings --test admin_panel.test.mjs after every change.
What every admin panel must have, on the SERVER, not only hidden on the page:
1. Each request asks: is there a login, and may this role do this? A viewer who sends the form by hand must get 403.
2. Passwords with scrypt, argon2 or bcrypt; the cookie HttpOnly, SameSite=Strict, and Secure on the real site; sessions end.
3. A form token (CSRF) in every form that changes something.
4. Only allowed values: a list of statuses, a list of columns that may be changed. Never take the name of a column from the request.
5. Values as parameters in SQL, and every text from the database escaped on the page: a customer may be called <script>.
6. The change and its line in the log (who, what, which row, before, after, when) in ONE transaction.
7. Pages of 50, search on the server, an index on what is searched. Never load a whole table.
Deleting: mark it as deleted (deleted_at) and ask once more; no button that removes rows for good.
Leave out passwords, tokens and card data from every list, also from the answer of the API.
The first admin: a command on the server that asks for the password, or an environment variable. Never a fixed password in the code, never a page "create admin".
Keep it plain: a table, one search field, the action in the row, the number of hits, clear words. Labels on all fields.
Check, by real requests: without login 401; viewer changes 403; wrong token 403; unknown status 400; unknown row 404; each of these leaves the data and the log untouched; a right change is there once in the table and once in the log; a search for % and for ' OR 1=1-- finds nothing; <script> as a name is shown as text. Then open it in the browser and do one change with the mouse.
