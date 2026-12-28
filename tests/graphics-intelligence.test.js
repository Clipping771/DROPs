// @ts-check
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const gameKb = require('../src/main/game-knowledge');
const gameKit = require('../src/main/game-kit');
const tools = require('../src/main/tools');
const craftUnity = require('../src/main/craft-unity');

test('detectGraphicsIntent translates vague visual prompts into pipeline & hardware budgets', () => {
  const nightUrp = gameKb.detectGraphicsIntent(
    'Make this nighttime urban driving scene look realistic and cinematic with wet road reflections and neon bloom',
    { unityFacts: { pipeline: 'UniversalRenderPipelineAsset' } },
  );
  assert.ok(nightUrp);
  assert.equal(nightUrp.pipeline, 'URP');
  assert.equal(nightUrp.hardware, 'high');
  assert.match(nightUrp.note, /Baseline first/);
  assert.ok(nightUrp.kb.some((k) => k.id === 'reflection_strategy'));
  assert.ok(nightUrp.kb.some((k) => k.id === 'emissive_bloom'));

  const mobile = gameKb.detectGraphicsIntent('Improve the graphics for a low-end mobile phone game with grass and trees', { unityFacts: { pipeline: 'Built-in' } });
  assert.ok(mobile);
  assert.equal(mobile.hardware, 'mobile');
  assert.match(mobile.budget, /shadowDist<=40m/);
  assert.ok(mobile.kb.some((k) => k.id === 'gpu_instancing'));

  const three = gameKb.detectGraphicsIntent('Make this Three.js architectural indoor room look photorealistic');
  assert.ok(three);
  assert.equal(three.pipeline, 'Three.js');

  assert.equal(gameKb.detectGraphicsIntent('Fix the score counter in HUD.cs'), null);
});

test('inspectSceneDeficiencies flags flat light, missing fog/shadows, pink shaders, realtime probe waste, and low FPS', () => {
  const issues = gameKb.inspectSceneDeficiencies({
    light: 'none',
    shadows: 0,
    fog: 0,
    pink: 3,
    metals: 5,
    probe: 0,
    probeRt: 2,
    audio: 'none',
    perf: { fps: 22, rends: 650, cols: 300 },
  });
  assert.ok(issues.some((i) => /Directional Light/i.test(i)));
  assert.ok(issues.some((i) => /shadows/i.test(i)));
  assert.ok(issues.some((i) => /fog/i.test(i)));
  assert.ok(issues.some((i) => /3 pink/i.test(i)));
  assert.ok(issues.some((i) => /5 metallic/i.test(i)));
  assert.ok(issues.some((i) => /2 realtime ReflectionProbes/i.test(i)));
  assert.ok(issues.some((i) => /22 FPS/i.test(i)));
  assert.ok(issues.some((i) => /AudioListener/i.test(i)));
});

test('unity_game_kit installs adaptive DropsAtmosphereSetup and GPU DropsInstancedScatter', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-gfxkit-'));
  try {
    const ctx = { root: dir, signal: new AbortController().signal, readFiles: new Map(), snapshot: async () => {}, onChange: () => {} };
    const prep = await tools.prepare(ctx, 'unity_game_kit', { systems: ['atmosphere', 'instancing'] });
    const out = await prep.run();
    assert.match(out, /Installed 2 Unity AAA kit files/);

    const atmo = fs.readFileSync(path.join(dir, gameKit.KIT_SYSTEMS.atmosphere.path), 'utf8');
    assert.match(atmo, /preset == "mobile"/);
    assert.match(atmo, /preset == "night"/);
    assert.match(atmo, /ReflectionProbeMode\.Baked/);

    const inst = fs.readFileSync(path.join(dir, gameKit.KIT_SYSTEMS.instancing.path), 'utf8');
    assert.match(inst, /Graphics\.DrawMeshInstanced/);
    assert.match(inst, /enableInstancing = true/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('craft-unity readPlay and playNote surface fog and realtime probe issues', () => {
  const parsed = craftUnity.readPlay([
    'DROPS_PLAY',
    'frames 90',
    'who 0 Car [Player]',
    'idle ',
    'camera ok',
    'light ok',
    'fog 0',
    'shadows 1',
    'audio ok',
    'probe 2',
    'probe_rt 2',
    'pink 0',
    'metals 4',
    'perf 48|210|60',
    ...craftUnity.KEYS.map((k) => `key ${k} `),
  ].join('\n'));
  assert.equal(parsed.fog, 0);
  assert.equal(parsed.probeRt, 2);

  const note = craftUnity.playNote({ dirty: false, scene: 'Assets/Night.unity' }, parsed);
  assert.match(note, /2 realtime ReflectionProbes updating every frame/);
  assert.match(note, /atmospheric fog is off/);
});
