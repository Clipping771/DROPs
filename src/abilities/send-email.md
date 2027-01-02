---
title: mail from a program: sending, templates, a safe test without a real mailbox
words: email mail smtp newsletter otp verification send inbox gmail google drive notification
when: \b(?:e-?mails?|smtp|newsletter|nodemailer|mailgun|resend|sendgrid)\b[^.\n]{0,30}\b(?:send|pathan\w*|verif\w*|template|system|notification|otp|form)\b|\b(?:send|pathan\w*)\b[^.\n]{0,25}\b(?:e-?mails?|newsletter|otp)\b|\bsmtp\b
---
Node: nodemailer; Python: smtplib with email.message.EmailMessage. Host, user and password only from environment variables with an .env.example; never in code or a log.
While building, nothing may reach real people. A test mailbox on this computer (npm i -D smtp-server mailparser):
new SMTPServer({ authOptional: true, disabledCommands: ['STARTTLS'], onData: async (stream, session, done) => { const m = await simpleParser(stream); box.push(m); done() } }).listen(2525) ; the program uses host 127.0.0.1 and port 2525 when NODE_ENV is not production.
Always html and text. Layout with tables and styles in the tags, 600 px wide, pictures with full https addresses; mail programs know no flex, grid or script.
Sending belongs behind the answer to the user: a queue or a table "outbox" with tries, otherwise a slow mail server holds the sign-up. An address in a header must not hold a line break. Limit how often one address can ask for a code; codes live 10 minutes, are stored hashed and work once. The answer to "forgot password" is the same whether the address exists or not.
So that it does not land in spam: the sender's own domain with SPF, DKIM and DMARC (the user sets these), a real reply address, List-Unsubscribe for newsletters, and only to people who agreed.
Gmail: an app password or OAuth, made by the user; Google Drive and Calendar: their own connector (search_tools "google drive"). Never send a real mail without the user's yes to who and what.
Check: the test mailbox holds exactly one mail with the right receiver, subject (also with Bangla letters) and a link that works; a second click on the button sends no second one; a server that is down gives no lost mail.
