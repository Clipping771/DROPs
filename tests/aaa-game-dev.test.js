// @ts-check
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const gameKit = require('../src/main/game-kit');
const gameKb = require('../src/main/game-knowledge');
const tools = require('../src/main/tools');
const craftUnity = require('../src/main/craft-unity');
const worldGen = require('../src/main/world-gen');

test('unity_game_kit installs all 8 AAA C# systems including interaction and save', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-gamekit-'));
  try {
    assert.equal(tools.validate('unity_game_kit', { systems: ['controller', 'camera', 'interaction', 'save'] }), null);
    const changes = [];
    const ctx = {
      root: dir,
      signal: new AbortController().signal,
      readFiles: new Map(),
      snapshot: async () => {},
      onChange: (rel) => changes.push(rel),
    };
    const prep = await tools.prepare(ctx, 'unity_game_kit', {});
    assert.equal(prep.kind, 'edit');
    const out = await prep.run();
    assert.match(out, /Installed 8 Unity AAA kit files/);
    assert.equal(changes.length, 8);

    for (const f of gameKit.selectKitFiles()) {
      const abs = path.join(dir, f.path);
      assert.ok(fs.existsSync(abs), `missing ${f.path}`);
    }
    const ctrl = fs.readFileSync(path.join(dir, 'Assets/Scripts/DROPsKit/DropsThirdPersonController.cs'), 'utf8');
    assert.match(ctrl, /UnityEngine\.InputSystem/);
    assert.match(ctrl, /CharacterController/);
    const inter = fs.readFileSync(path.join(dir, 'Assets/Scripts/DROPsKit/DropsInteractionManager.cs'), 'utf8');
    assert.match(inter, /InteractionPriority/);
    const save = fs.readFileSync(path.join(dir, 'Assets/Scripts/DROPsKit/DropsSaveSystem.cs'), 'utf8');
    assert.match(save, /DropsSaveData/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('game-knowledge selectively retrieves relevant rules and detects missing systems', () => {
  const items = gameKb.retrieveGameKnowledge({ text: 'Import vehicle glb and fix chrome and NPC interaction', maxItems: 3 });
  assert.ok(items.length >= 2 && items.length <= 3);
  const ids = items.map((x) => x.id);
  assert.ok(ids.includes('pink_import'));
  assert.ok(ids.includes('plastic_chrome'));

  const missing = gameKb.detectMissingGameSystems('Build an open-world RPG with currency, NPC dialogue, vehicle driving, and audio sfx', []);
  assert.ok(missing.some((m) => /persistence/i.test(m)));
  assert.ok(missing.some((m) => /interaction priority/i.test(m)));
  assert.ok(missing.some((m) => /audio/i.test(m)));
});

test('preflightUnityCode and inputNote catch pink shaders, Update allocations, async import, and dark chrome', () => {
  const badCode = `
    void Start() {
      File.WriteAllBytes("Assets/car.glb", bytes);
      var obj = AssetDatabase.LoadAssetAtPath<GameObject>("Assets/car.glb");
      var m = Shader.Find("Standard");
    }
    void Update() {
      var x = Instantiate(prefab);
      var c = Camera.main.GetComponent<Camera>();
    }
  `;
  const warnings = gameKb.preflightUnityCode(badCode, { pipeline: 'UniversalRenderPipelineAsset' });
  assert.ok(warnings.some((w) => /Pink shader risk/i.test(w)));
  assert.ok(warnings.some((w) => /Instantiate\(\) inside Update/i.test(w)));
  assert.ok(warnings.some((w) => /Camera\.main/i.test(w)));
  assert.ok(warnings.some((w) => /AssetDatabase\.Refresh/i.test(w)));

  const note = craftUnity.inputNote({ unity: { input: 1, pipeline: 'UniversalRenderPipelineAsset' } }, { contents: badCode });
  assert.match(note, /\[DROPs preflight\]/);
  assert.match(note, /\[DROPs game engineering\]/);
});

test('craft-unity NOTES and readPlay/playNote cover AAA systems, pink materials, missing probes, and perf telemetry', () => {
  assert.match(craftUnity.NOTES, /unity_game_kit/);
  assert.match(craftUnity.NOTES, /Directional Light/);

  const parsed = craftUnity.readPlay([
    'DROPS_PLAY',
    'frames 90',
    'who 0 Player [Player]',
    'idle ',
    'camera ok',
    'light none',
    'audio none',
    'audio_src 0',
    'probe 0',
    'pink 2',
    'metals 3',
    'perf 66|140|85',
    'mouse moved',
    ...craftUnity.KEYS.map((k) => `key ${k} `),
  ].join('\n'));
  assert.equal(parsed.pink, 2);
  assert.equal(parsed.metals, 3);
  assert.equal(parsed.probe, 0);
  assert.deepEqual(parsed.perf, { fps: 66, rends: 140, cols: 85 });

  const note = craftUnity.playNote({ dirty: false, scene: 'Assets/S.unity' }, parsed);
  assert.match(note, /2 renderer material\(s\) are pink/);
  assert.match(note, /3 metallic material\(s\) in scene with 0 ReflectionProbes/);
  assert.match(note, /~66 FPS, 140 active renderers, 85 colliders/);
});

test('world-gen preserves DROPs_Manual and craft-3d-kit checks normals and dark chrome', () => {
  const cs = worldGen.buildUnityEditorScript('Assets/WorldData/savar');
  assert.match(cs, /DROPs_Manual/);
  const kitPy = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'craft-3d-kit.js'), 'utf8');
  assert.match(kitPy, /recalc_face_normals/);
  assert.match(kitPy, /dark chrome risk/);
});
