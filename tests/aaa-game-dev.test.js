// @ts-check
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const gameKit = require('../src/main/game-kit');
const tools = require('../src/main/tools');
const craftUnity = require('../src/main/craft-unity');

test('unity_game_kit installs all 6 AAA C# systems into Assets/Scripts/DROPsKit and Assets/Editor', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-gamekit-'));
  try {
    assert.equal(tools.validate('unity_game_kit', { systems: ['controller', 'camera'] }), null);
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
    assert.match(out, /Installed 6 Unity AAA kit files/);
    assert.equal(changes.length, 6);

    for (const f of gameKit.selectKitFiles()) {
      const abs = path.join(dir, f.path);
      assert.ok(fs.existsSync(abs), `missing ${f.path}`);
    }
    const ctrl = fs.readFileSync(path.join(dir, 'Assets/Scripts/DROPsKit/DropsThirdPersonController.cs'), 'utf8');
    assert.match(ctrl, /UnityEngine\.InputSystem/);
    assert.match(ctrl, /CharacterController/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('craft-unity NOTES and readPlay/playNote cover AAA systems, mouse, light, and audio', () => {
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
    'mouse moved',
    ...craftUnity.KEYS.map((k) => `key ${k} `),
  ].join('\n'));
  assert.equal(parsed.light, 'none');
  assert.equal(parsed.audio, 'none');
  assert.equal(parsed.mouse, 'moved');

  const note = craftUnity.playNote({ dirty: false, scene: 'Assets/S.unity' }, parsed);
  assert.match(note, /no Light in the scene/);
  assert.match(note, /no AudioListener in the scene/);
});
