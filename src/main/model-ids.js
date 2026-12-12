// Model classification and catalog metadata are available before any transport loads.
const PROVIDERS = {
  openai: { label: 'OpenAI', baseURL: 'https://api.openai.com/v1', env: 'OPENAI_API_KEY', keyUrl: 'https://platform.openai.com/api-keys', reasoning: true },
  deepseek: { label: 'DeepSeek', baseURL: 'https://api.deepseek.com/v1', env: 'DEEPSEEK_API_KEY', keyUrl: 'https://platform.deepseek.com/api_keys' },
  mistral: { label: 'Mistral', baseURL: 'https://api.mistral.ai/v1', env: 'MISTRAL_API_KEY', keyUrl: 'https://console.mistral.ai/api-keys' },
  groq: { label: 'Groq', baseURL: 'https://api.groq.com/openai/v1', env: 'GROQ_API_KEY', keyUrl: 'https://console.groq.com/keys' },
  xai: { label: 'xAI (Grok)', baseURL: 'https://api.x.ai/v1', env: 'XAI_API_KEY', keyUrl: 'https://console.x.ai' },
  openrouter: { label: 'OpenRouter', baseURL: 'https://openrouter.ai/api/v1', env: 'OPENROUTER_API_KEY', keyUrl: 'https://openrouter.ai/keys', headers: { 'HTTP-Referer': 'https://github.com/Clipping771/DROPs', 'X-Title': 'DROPs' } },
  together: { label: 'Together AI', baseURL: 'https://api.together.xyz/v1', env: 'TOGETHER_API_KEY', keyUrl: 'https://api.together.ai/settings/api-keys' },
  fireworks: { label: 'Fireworks', baseURL: 'https://api.fireworks.ai/inference/v1', env: 'FIREWORKS_API_KEY', keyUrl: 'https://fireworks.ai/account/api-keys' },
  cerebras: { label: 'Cerebras', baseURL: 'https://api.cerebras.ai/v1', env: 'CEREBRAS_API_KEY', keyUrl: 'https://cloud.cerebras.ai' },
  lmstudio: { label: 'LM Studio (local)', baseURL: 'http://127.0.0.1:1234/v1', noKey: true, local: true },
  custom: { label: 'Custom endpoint', baseURL: '', custom: true },
};

const providerId = (model) => (typeof model === 'string' ? model.split(':')[0] : '');
const isOai = (model, settings) => {
  const pid = providerId(model);
  return Object.hasOwn(PROVIDERS, pid) || pid.startsWith('cp_') || !!(settings?.customProviders || []).some((x) => x && x.id === pid);
};
const isGemini = (model) => /^gemini|^gemma/.test(model || '');
const isOllama = (model) => typeof model === 'string' && model.startsWith('ollama:');

module.exports = { PROVIDERS, providerId, isOai, isGemini, isOllama };
