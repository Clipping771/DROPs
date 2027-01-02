---
title: look into a database, change data safely, make slow queries fast
words: database sql sqlite postgres mysql mongodb table query index migration schema backup
when: \b(?:database|sqlite|postgres\w*|mysql|mariadb|mongo\w*|supabase|prisma|sql)\b[^.\n]{0,40}\b(?:dekh\w*|view|show|change|update|fix|slow|fast|query|queries|migrat\w*|backup|schema|tables?|index|check)\b|\b(?:slow|optimi[sz]e|migrat\w*|backup|show|list|look into|dekhao|dekho)\b[^.\n]{0,20}\b(?:database|db|sql|quer(?:y|ies))\b
---
Find out first which one it is and whether it is the real one: .env, docker-compose, ORM settings. A host that is not localhost counts as live: only read there, and ask before anything else. Never print the password or the whole address.
Without installing: SQLite: node --no-warnings with require('node:sqlite').DatabaseSync (Node 22 and newer) or python sqlite3; PostgreSQL: psql or the package pg; MySQL: mysql2; MongoDB: mongosh or mongodb. Use a script file, not long commands with quotes.
Look: names of the tables, columns, number of rows, five rows of each (LIMIT 5; leave out columns with passwords, tokens and private data).
Change data: 1. backup (sqlite: VACUUM INTO 'copy.db'; pg_dump; mysqldump). 2. SELECT with the same WHERE: how many rows, which. 3. BEGIN; UPDATE or DELETE; compare the number of changed rows with 2; only then COMMIT, else ROLLBACK. Values always as parameters, never glued into the text.
Change the shape: by the migrations of the project, never by hand. In steps that the running program survives: add the column empty, fill it in parts, then make it required, drop the old one in a later release.
Slow: EXPLAIN (SQLite: EXPLAIN QUERY PLAN, PostgreSQL: EXPLAIN (ANALYZE, BUFFERS)). "SCAN" or "Seq Scan" over a large table with a filter wants an index on the columns of WHERE, then ORDER BY. CREATE INDEX CONCURRENTLY on a live PostgreSQL. Many equal queries in a loop (N+1): one query with JOIN or IN.
An admin page for the user: for a start their own browser with sqlite-web or Adminer (Docker) on 127.0.0.1 only; a page of the product needs login, role check, pages of 50, search, and a log of who changed what.
Check: rows before and after, the sum of something that must not change, the plan before and after with time in ms, and that the backup can be opened.
