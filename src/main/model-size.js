// How large a model is, in billions of parameters: what its server says, then its name, then what a bare name stands for.
const told = new Map();

/** Remembers the size a server states ("27B", "270M"). */
function rememberSize(model, stated) {
  const m = String(stated || '').match(/^([\d.]+)\s*([BM])/i);
  if (m && Number(m[1]) > 0) told.set(model, Number(m[1]) / (m[2].toUpperCase() === 'M' ? 1000 : 1));
}

// Names without a size. Ollama's plain tag means its default size; these defaults have at most 8B.
const SMALL = [
  /^(?:llama3(?:\.[12])?|llama2|gemma3n?|qwen3|qwen2(?:\.5)?(?:-coder)?|mistral|phi3|deepseek-r1|orca-mini)(?::latest)?$/i,
  /^(?:tinyllama|smollm\d?|tinydolphin|stablelm\d?-zephyr|phi-?[34](?:\.\d)?-mini|granite\d?(?:\.\d)?-(?:tiny|micro))\b/i,
];

/** @returns {number | null} billions of parameters, or null when nothing states it */
function sizeOf(model) {
  const id = String(model || '');
  if (told.has(id)) return told.get(id);
  const named = id.match(/(?:^|[^a-z0-9.])e?(\d+(?:\.\d+)?)b(?![a-z0-9])/i) || id.match(/(?:^|[^a-z0-9.])(\d+)m(?![a-z0-9])/i);
  if (named) return /m$/i.test(named[0]) ? Number(named[1]) / 1000 : Number(named[1]);
  const bare = id.slice(id.indexOf(':') + 1), last = bare.slice(bare.lastIndexOf('/') + 1);
  return SMALL.some((re) => re.test(last) || re.test(id)) ? 4 : null;
}

module.exports = { rememberSize, sizeOf };
