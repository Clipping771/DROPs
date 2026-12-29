# DROPs in your own program

The same agent as the app and the command line, without a window. Node 22 or newer. DROPs is not on npm: load it from its folder.

```js
const { query, run, tool } = require('C:/DROPS/DROPs/src/sdk.js');

const stock = tool({
  name: 'stock',
  description: 'How many pieces of a part are in our store',
  input: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
  readOnly: true,
  run: async ({ id }) => ({ id, pieces: 12 }),
});

for await (const e of query({ prompt: 'Is part A-7 in the store?', project: 'C:/app', tools: [stock] })) {
  if (e.type === 'text-delta') process.stdout.write(e.text);
  if (e.type === 'result') console.log(e.ok, e.answer);
}

const result = await run({ prompt: 'Fix the failing test', project: 'C:/app', approve: (p) => !p.dangerous });
```

| Option | Meaning |
|---|---|
| `prompt` | the task (needed) |
| `project` | the folder to work in; default: the current one |
| `model`, `effort`, `fallback` | as in the app; default `auto`, `high`; `fallback` is a list of models |
| `mode` | `ask` (default), `auto-edit`, `plan`, `review`, `spec`, `sandbox`, `auto-review`, `yolo` |
| `approve(p)` | is asked before anything that needs a permission: `{ kind, tool, input, summary, dangerous, reason }`. Only `true` allows it. Without it the answer is always no |
| `allowDangerous` | dangerous commands reach `approve` too; without it they are refused |
| `tools` | functions of your program. They count as trusted: only one with `destructive: true` asks first, and in read-only modes only those with `readOnly: true` run |
| `session` | a file: the chat is saved there and goes on from it the next time |
| `signal`, `timeoutMs`, `maxSteps`, `maxCost`, `maxTokens` | stop and limits |
| `requireVerification`, `language`, `mcpConfig` | as on the command line |

Events: `text-delta`, `tool-start`, `tool-end`, `notice`, `auto-model`, `error`, and at the end `result` (`ok`, `answer`, `changes`, `usage`, `errors`, `verification`, ...).

- Keys come from the environment (`DROPS_ANTHROPIC_API_KEY`, ...) or from the app. A server of your own: `DROPS_CUSTOM_BASE_URL` and the model `custom:<name>`.
- Leaving the loop stops the task. While no event comes, use `signal`.
- Two queries in one process run one after the other. For more at one time start more processes.
- Computer use is never available here: nobody watches.
