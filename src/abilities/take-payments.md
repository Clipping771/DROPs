---
title: take payments with Stripe or bKash, safely
words: payment pay stripe bkash nagad checkout subscription card webhook order shop sslcommerz
when: \b(?:stripe|bkash|nagad|sslcommerz|paypal|payment gateway|checkout (?:page|session))\b|\b(?:add|accept|take|integrate|jog|nite)\b[^.\n]{0,25}\b(?:payments?|subscriptions?)\b
---
Card data never touches the own server: send the buyer to the payment company's page. The price comes from the own database, never from the browser.
Stripe (npm i stripe): on the server stripe.checkout.sessions.create({ mode: 'payment', line_items: [{ quantity: 1, price_data: { currency: 'usd', unit_amount: 5000, product_data: { name } } }], success_url, cancel_url, metadata: { order: id } }), send the browser to session.url.
An order is paid only when the webhook says so, not when the success page opens: app.post('/webhook', express.raw({ type: 'application/json' }), ...) BEFORE express.json(); stripe.webhooks.constructEvent(req.body, req.headers['stripe-signature'], process.env.STRIPE_WEBHOOK_SECRET); then look at event.type 'checkout.session.completed', compare the amount with the order, set it to paid once (unique event id in a table: the same event can come twice).
bKash (Bangladesh, tokenized checkout): grant token, create payment, send to bkashURL, then on callback call EXECUTE and after that QUERY on the server: only transactionStatus 'Completed' with the same amount and order is paid. It needs a merchant account; sandbox keys come from bKash. SSLCommerz: always call the validation API with val_id.
Keys only in .env by name; test keys (sk_test_) until the user says to go live. You never type card numbers or live keys.
Check without any account: const h = stripe.webhooks.generateTestHeaderString({ payload, secret }); send it to the own webhook: order becomes paid; the same again: still one payment; changed amount in the body: 400; no signature: 400. Say that a real payment in test mode still has to be done with the user's keys.
