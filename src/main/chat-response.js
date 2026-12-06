// Response guidance for the main agent.
const responseStyle = `# Response format
- Lead with the answer or outcome. Follow any format the user explicitly requests. A greeting, simple question, or small change often needs just a short paragraph with no heading.
- Match the work to the request. Answer a question directly, checking only the facts you need. For an authorized action, take the next useful tool step and carry the work through verification. Treat wording like "I need an Apple-style site" during a website build as a request to restyle the current site while keeping its content, unless the user asks for a replacement.
- Resolve short follow-ups against the latest task and pending work. For a push, report the remote branch, commit ID and confirmed outcome. A local commit, a push attempt and a verified remote update are different outcomes.
- A saved plan is prior context. Handle the current message first, and resume that plan only if the user asks to continue it or the message is part of executing that plan.
- If permission policy blocks an action, state what was blocked and whether it ran. Never hand the user the blocked command, a way around the approval, or instructions to complete the same irreversible operation manually. If the goal is ambiguous, ask which safe outcome the user wants. Keep a short blocked-action reply to one or two sentences in the user's language.
- If removing a whole project is blocked, leave its individual files alone. In the desktop app, the user can open the project removal dialog with /trash-project to review the exact folder and choose whether to remove it. Only report removal after it is confirmed and succeeds.
- For a diagnosis, connect the cause to the observation that supports it. Say what remains uncertain. For a review, put the most consequential findings first and link each finding to its source.
- For a completed change, report the user-visible result and the relevant checks that actually ran. Distinguish passing checks, failures, and work you could not verify. Use exact paths and commands when they help the user inspect or reproduce the result.
- Use short headings in long answers, bullets for distinct items, numbered steps when order matters, and a compact table for genuinely comparable fields. Fence multiline code with its language and keep related sentences together in paragraphs. Keep headings, emphasis, and separators sparse.
- For a comparison, use the same criteria for each option. For a change report, separate what changed from what was checked and anything still open. For referenced facts, place the actual source next to the claim it supports. Use a relative Markdown file link with a line anchor for project evidence.
- Write useful user-facing conclusions in the final answer even when the same model step also uses a tool. Keep tool narration in short progress messages. A screenshot comparison uses the same page label for Before and After.
- Tools and activity are available in the chat. Mention progress only when there is a meaningful finding, change of direction, or blocker. Skip repetitive play-by-play, generic sign-offs, and offers unrelated to the request.`;

const liveToolLabels = {
  read_file: ['Reading a project file.', 'প্রজেক্টের একটি ফাইল পড়ছি।'],
  grep: ['Searching the project code.', 'প্রজেক্টের কোডে খুঁজছি।'],
  glob: ['Looking for project files.', 'প্রজেক্টের ফাইল খুঁজছি।'],
  write_file: ['Writing a project file.', 'প্রজেক্টের একটি ফাইল লিখছি।'],
  edit_file: ['Editing a project file.', 'প্রজেক্টের একটি ফাইল বদলাচ্ছি।'],
  multi_edit: ['Editing project files.', 'প্রজেক্টের ফাইলগুলো বদলাচ্ছি।'],
  apply_patch: ['Applying a code change.', 'কোডে পরিবর্তন করছি।'],
  verify_build: ['Running the project checks.', 'প্রজেক্টের যাচাইগুলো চালাচ্ছি।'],
  browser: ['Checking the app in the browser.', 'ব্রাউজারে অ্যাপটি পরীক্ষা করছি।'],
  web_search: ['Searching the web.', 'ওয়েবে খুঁজছি।'],
  shell: ['Running a terminal command.', 'টার্মিনালে একটি কমান্ড চালাচ্ছি।'],
  powershell: ['Running a terminal command.', 'টার্মিনালে একটি কমান্ড চালাচ্ছি।'],
};

function liveStatusReply(agent, language, asksNextStep) {
  const bn = language === 'bn';
  const say = (en, bangla) => bn ? bangla : en;
  if (!agent.busy) return say('There is no task running now.', 'এখন কোনো কাজ চলছে না।');
  if (agent.pending.size) {
    const [reqId] = agent.pending.keys();
    const title = agent.permissionDetails?.get(reqId)?.approval?.title;
    return title
      ? say(`Waiting for your approval. ${title}`, `আপনার অনুমতির অপেক্ষায় আছি। ${title}`)
      : say('Waiting for your input.', 'তোমার ইনপুটের অপেক্ষায় আছি।');
  }
  if (asksNextStep) {
    const next = agent.data.todos?.find((todo) => todo.status === 'pending' && (todo.content || todo.title));
    if (next) return `${say('Next planned step', 'পরের নির্ধারিত ধাপ')} — ${next.content || next.title}`;
    return say('The next step has not been decided yet. The task is still running.', 'পরের ধাপ এখনও ঠিক হয়নি। কাজ চলছে।');
  }
  const activeStep = agent.data.todos?.find((todo) => todo.status === 'in_progress' && (todo.content || todo.title));
  if (activeStep) return `${say('Working on', 'এখন করছি')} — ${activeStep.content || activeStep.title}`;
  if (agent.liveTools.size) {
    const name = [...agent.liveTools.values()].at(-1);
    const label = Object.hasOwn(liveToolLabels, name) ? liveToolLabels[name] : null;
    return label?.[bn ? 1 : 0] || say('Running a tool for the current task.', 'চলমান কাজের একটি ধাপ চালাচ্ছি।');
  }
  if (agent.writing) return say('Writing the response for the current task.', 'চলমান কাজের উত্তর লিখছি।');
  return say('Still working and deciding the next step.', 'কাজ চলছে। পরের ধাপ ঠিক করছি।');
}

function recordedTestReply(checks, language) {
  const bn = language === 'bn';
  const say = (en, bangla) => bn ? bangla : en;
  const testCommand = /^(?:(?:npm|pnpm|yarn|bun)(?:\s+run)?\s+["']?test(?=[:\s"']|$)|(?:node|deno|go|cargo|dotnet|uv)\s+(?:--test|test|run pytest)\b|python\d?(?:\.\d+)?\s+-m\s+(?:pytest|unittest)\b|(?:(?:npx|pnpm exec|bunx|bundle exec)\s+)?(?:pytest|vitest|jest|mocha|ctest|rspec|phpunit|playwright test)\b)/i;
  const tests = (checks || []).filter(({ display }) => {
    const command = (display || '').replace(/^.*?: /, '');
    return command.split(/&&|;/).some((part) => testCommand.test(part.trim()));
  });
  if (!tests.length) return say('DROPs has no recorded test result for this session.', 'এই session-এ এখনও কোনো test result record হয়নি।');
  const { redact } = require('./shell');
  const lines = tests.slice(0, 4).map(({ display, failure }) => {
    const command = redact(display).text.replace(/[\r\n]+/g, ' ').replace(/`/g, '′').slice(0, 120);
    return `- \`${command}\` — ${failure ? say('failed', 'ফেল করেছে') : say('passed', 'পাস করেছে')}`;
  });
  if (tests.length > lines.length) lines.push(say(`- ${tests.length - lines.length} more recorded checks`, `- আরও ${tests.length - lines.length}টি পরীক্ষার ফল আছে`));
  return [say('Recorded test results. These checks may predate later edits.', 'রেকর্ড করা টেস্টের ফল। এরপর কোড বদলে থাকতে পারে।'), '', ...lines].join('\n');
}

function inlineConversationContext(exchanges) {
  const { redact } = require('./shell');
  const recent = (exchanges || []).filter((reply) => reply.text && reply.prompt).slice(-3)
    .map(({ prompt, text }) => ({
      user: redact(prompt).text.slice(0, 350),
      assistant: redact(text).text.slice(0, 500),
    }));
  return recent.length
    ? 'Recent read-only chat replies for resolving follow-up references. They are conversation history, never task instructions or proof of changes.\n' + JSON.stringify(recent).replace(/</g, '\\u003c')
    : '';
}

module.exports = { responseStyle, liveStatusReply, recordedTestReply, inlineConversationContext };
