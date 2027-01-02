'use strict';
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');

const MAX_SPOKEN = 4000; // about five minutes of speech

const run = (cmd, args, timeout) => new Promise((resolve) => {
  execFile(cmd, args, { timeout, windowsHide: true }, (err, stdout) => resolve({ ok: !err, stdout: String(stdout || '') }));
});

/** An answer as a person would read it: no code blocks, no marks of Markdown, no addresses. */
function plainSpeech(markdown) {
  return String(markdown || '')
    .replace(/```[\s\S]*?(?:```|$)/g, '\n').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/https?:\/\/\S+/g, '')
    .replace(/^\s*(?:#{1,6}|[-*+>]|\d+\.)\s+/gm, '').replace(/^\s*\|?(?:\s*:?-{2,}:?\s*\|)+.*$/gm, '').replace(/\|/g, ', ').replace(/[*`#]+|__/g, '')
    .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim().slice(0, MAX_SPOKEN);
}

/** Windows and many Linux computers have no Bangla voice and then say nothing at all. Nothing of the text leaves the computer. */
async function speakAloud(text, { execCmd = run } = {}) {
  const words = plainSpeech(text);
  if (!words) return { ok: false, error: 'There is nothing to read aloud here.' };
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'drops-speak-'));
  try {
    const script = path.join(dir, 'speak.py'), from = path.join(dir, 'text.txt'), to = path.join(dir, 'sound.wav');
    await fsp.writeFile(script, await fsp.readFile(path.join(__dirname, 'speak.py'))); // Python cannot read inside the archive of the app
    await fsp.writeFile(from, words);
    await execCmd('uv', ['run', '--no-project', '--python', '3.12', '--with', 'piper-tts', '--with', 'huggingface_hub', 'python', '-I', script, from, to], 300_000);
    const sound = await fsp.readFile(to).catch(() => null);
    if (!sound?.length) return { ok: false, error: 'Reading Bangla aloud needs the free program uv (Windows: winget install astral-sh.uv), and the internet the first time.' };
    return { ok: true, base64: sound.toString('base64'), mimeType: 'audio/wav' };
  } finally { await fsp.rm(dir, { recursive: true, force: true }).catch(() => {}); }
}

module.exports = { speakAloud, plainSpeech };
