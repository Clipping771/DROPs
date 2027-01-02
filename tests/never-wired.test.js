'use strict';
const { test } = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { neverWiredFindings } = require('../src/main/agent-completion'), { turnResult } = require('../src/main/turn-result'), { stepLimit, stopWithError } = require('../src/main/agent-turn');

function project(t, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-wired-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true }); fs.writeFileSync(path.join(dir, name), text); }
  return dir;
}
const ask = (dir, names, before = null) => {
  const s = { data: { projectDir: dir, lastUserGoal: { at: 1 }, turns: [{ at: 1, files: Object.fromEntries(names.map((n) => [path.join(dir, n), before])) }] }, emit() {} }, run = { edited: true }, out = [];
  neverWiredFindings(s, { run }, out); const again = []; neverWiredFindings(s, { run }, again); return { text: out.join('\n'), again, run };
};
const CARS = "export class Car {\n  constructor() {\n    this.driver = null; // 'player' | null | 'ai'\n  }\n  enter() { this.driver = 'player'; }\n  update(dt) {\n    if (this.driver === 'ai') this.go(dt);\n    if (this.driver === 'player') this.go(dt);\n  }\n  go(dt) {\n    this.x += dt;\n  }\n  paint(color) {\n    this.color = color;\n  }\n}\n";

test('a game whose cars wait for a driver nobody ever sets is sent back once, and the card names it afterwards', (t) => {
  const dir = project(t, { 'car.js': CARS, 'main.js': "import { Car } from './car.js';\nconst c = new Car(); c.enter(); c.update(1);\n" }), r = ask(dir, ['car.js', 'main.js']);
  assert.match(r.text, /car\.js:7 asks for driver === 'ai', but nothing ever sets 'ai'/); assert.match(r.text, /car\.js:13 paint\(\) is never called/);
  assert.doesNotMatch(r.text, /'player'|\bgo\(\)|enter\(\)|update\(\)/);
  assert.equal(r.again.length, 0); assert.equal(r.run.neverWired.length, 2);
  const card = turnResult({ turn: { at: 1, files: { a: {} } }, run: { ...r.run, diagErrors: new Map() }, todos: [] });
  assert.ok(card.open.some((x) => /can never run: car\.js:7/.test(x)), JSON.stringify(card));
});

// The game passed its own "pistol" test, because the test called giveWeapon() itself: in the game nobody could get one.
test('what only a test calls is not connected', (t) => {
  const files = { 'player.js': 'export class Player {\n  give(id) {\n    this.w = id;\n  }\n  walk() {\n    this.x++;\n  }\n}\n', 'main.js': "import { Player } from './player.js';\nnew Player().walk();\n" }, names = Object.keys(files);
  for (const name of ['js/harness.js', 'tests/player.js', 'player.test.js']) {
    const r = ask(project(t, { ...files, [name]: "new Player().give('pistol');\n" }), [...names, name]).text;
    assert.match(r, /player\.js:2 give\(\) is called only by a test/); assert.doesNotMatch(r, /walk/);
  }
  assert.equal(ask(project(t, { ...files, 'latest.js': "p.give('pistol');\n" }), names).text, '');
});

test('connected code, code that stood there before, a package for others and words from outside are left alone', (t) => {
  const main = "import { Car } from './car.js';\nconst c = new Car(); c.enter(); c.update(1); c.paint(2);\n";
  assert.equal(ask(project(t, { 'car.js': CARS, 'main.js': `${main}c.driver = Math.random() > .5 ? 'ai' : null;\n` }), ['car.js', 'main.js']).text, '');
  assert.equal(ask(project(t, { 'car.js': CARS, 'main.js': main }), ['car.js', 'main.js'], 'old text').text, '');
  assert.equal(ask(project(t, { 'a.js': "export function read(e) {\n  return e.action === 'click';\n}\n", 'page.html': '<button onclick="read(event)">x</button>' }), ['a.js', 'page.html']).text, '');
  const lib = { 'a.js': 'export function add(a, b) {\n  return a + b;\n}\n', 'b.js': 'export function sub(a, b) {\n  return a - b;\n}\n' };
  assert.match(ask(project(t, lib), ['a.js', 'b.js']).text, /add\(\) is never called/);
  assert.equal(ask(project(t, { ...lib, 'package.json': '{"main":"a.js"}' }), ['a.js', 'b.js']).text, '');
});

// The run that showed it: 250 good answers of the model, then "An error ended the work" and "[Request interrupted by user]".
test('the step limit grows with a long order, a chosen limit stays, and the reason for a stop is kept', () => {
  assert.equal(stepLimit({ maxSteps: 250 }, 208), 962); assert.equal(stepLimit({ maxSteps: 250 }, 12), 250); assert.equal(stepLimit({}, 0), 250);
  assert.equal(stepLimit({ maxSteps: 250 }, 5000), 1000); assert.equal(stepLimit({ maxSteps: 40 }, 208), 40); assert.equal(stepLimit({ maxSteps: 0 }, 208), 0); assert.equal(stepLimit({ autonomousMode: true }, 208), 2500);
  // The settings always carry 250 as their default, so the switch for long work changed nothing.
  assert.equal(stepLimit({ maxSteps: 250, autonomousMode: true }, 0), 2500); assert.equal(stepLimit({ maxSteps: 40, autonomousMode: true }, 0), 40);
  const sealed = [], s = { data: {}, emit() {}, sealTranscript: (note) => sealed.push(note) }, turn = { opts: { model: 'm' } };
  stopWithError(s, turn, { message: 'Stopped after 250 steps (limit in Settings).' });
  assert.match(sealed[0], /Stopped after 250 steps/); assert.equal(s.data.lastError.message, 'Stopped after 250 steps (limit in Settings).');
});

// Every test of cars.js passed and the meter showed 29 mph, but the loop of the game updated all its parts except the cars: 26 of them stood still.
test('a part of the program that is made and never stepped is named, and the ways to step it are known', () => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), { neverWired } = require('../src/main/never-wired'), root = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-step-'));
  const put = (f, text) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), text); };
  const cars = '/* The cars\n   of the town */\nexport default class Cars {\n  update(dt) { this.x = dt; }\n  enter() { return 1; }\n}\n', ai = 'export default class Ai {\n  constructor(o) { this.o = o; }\n  update(dt) { this.t = dt; }\n}\n';
  const main = (loop, make = 'const ai = new Ai({ cars });') => `import Cars from './cars.js';\nimport Ai from './ai.js';\nconst cars = new Cars();\n${make}\nfunction loop(dt) { ai.update(dt); cars.enter(); ${loop} }\nsetInterval(loop, 16);\n`;
  const said = (loop, make, files = {}) => { put('js/cars.js', cars); put('js/ai.js', ai); put('js/main.js', main(loop, make)); put('tests/cars.test.js', 'const cars = 1; cars.update(1);\n'); for (const [f, x] of Object.entries(files)) put(f, x); return neverWired(root, ['js/ai.js', 'js/cars.js', 'js/main.js'].map((f) => path.join(root, f))).map((x) => `${x.file}:${x.line} ${x.what}`).join('\n'); };
  try {
    assert.match(said(''), /^js\/cars\.js:4 .*Cars.*update\(\).*"cars".*$/);
    assert.match(said('', undefined, { 'js/ai.js': `export function aaa() {\n  return 1;\n}\n${ai}` }), /^js\/cars\.js:4 /, 'before the small things');
    for (const loop of ['cars.update(dt);', 'cars?.update(dt);', '[ai, cars].forEach((p) => p.update(dt));', 'parts.push(cars);', 'requestAnimationFrame(cars.update);']) assert.equal(said(loop), '', loop);
    assert.match(said('', 'const ai = new Ai(cars);'), /cars\.js/, 'handed on, and never stepped there'); assert.equal(said('', 'const ai = new Ai(cars);', { 'js/ai.js': ai.replace('this.t = dt;', 'this.o.update(dt);') }), '', 'stepped under its other name');
    assert.equal(said('', 'const ai = new Ai({}); engine.register(cars);'), '', 'given to something that is not ours');
    assert.equal(said('', 'const parts = { cars }; const ai = new Ai({}); Object.values(parts);'), '', 'part of a list');
    assert.equal(said('', undefined, { 'js/ai.js': ai.replace('this.t = dt;', 'this.o.cars.update(dt);') }), '', 'the one it was handed to steps it');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
