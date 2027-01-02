// Small helpers shared by the agent loop modules (agent.js, agent-turn.js), kept here to avoid a
// require cycle between them.

const STOPPED_BY_ERROR = '[DROPs] Stopped by an error:';

/** Whether a model can read images (screenshots). Text-only models get a description instead. */
function modelSeesImages(model) {
  const m = String(model || '').toLowerCase();
  if (m.startsWith('ollama:') || m.startsWith('lmstudio:')) return /vision|llava|-vl\b|vl:|minicpm-v|moondream|gemma3|gemma4|llama3\.2-vision|granite.*vision|qwen2\.5vl|qwen3-vl/.test(m);
  if (/[-_/.](?:vl|vision)(?=$|[-_:.])/.test(m)) return true; // a picture model of a family that is text only otherwise
  if (/deepseek-v4\.1-flash-1214/.test(m)) return true; // measured: it read 3 of 3 pictures of random colours; the others of its family are not measured
  if (/deepseek|nemotron|kimi|minimax|glm-(?!.*v)|qwen3(?!.*vl)|qwq|llama-3\.[13]|mistral-(small|nemo)|gpt-oss/.test(m)) return false;
  return true;
}

// Every request resends the whole history, so only the newest few images a tool read stay in it;
// older ones become a short note (the agent can read the file again if it needs to).
function dropOldToolImages(messages, keep) {
  let seen = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const c = messages[i].content;
    if (!Array.isArray(c)) continue;
    for (let j = c.length - 1; j >= 0; j--) {
      if (c[j]?.type === 'image' && c[j]._toolImage && ++seen > Math.max(0, keep)) c[j] = { type: 'text', text: '[an image read earlier was removed to save context; read the file or take the picture again to see it]', _toolImage: true };
    }
  }
}

function planHash(plan, includeRuntime = false) {
  if (!plan || typeof plan !== 'object') return '';
  const tasks = Array.isArray(plan.tasks) ? plan.tasks : [];
  const payload = JSON.stringify({
    goal: plan.goal || '',
    architecture: plan.architecture || '',
    files: Array.isArray(plan.files) ? plan.files : [],
    steps: Array.isArray(plan.steps) ? plan.steps : [],
    verification: plan.verification || '',
    ...(tasks.length ? { tasks: includeRuntime ? tasks : tasks.map(({ status, evidence, blocker, unchecked, recheck, ...definition }) => definition) } : {}),
  });
  return require('crypto').createHash('sha256').update(payload).digest('hex');
}

module.exports = { STOPPED_BY_ERROR, modelSeesImages, dropOldToolImages, planHash };
