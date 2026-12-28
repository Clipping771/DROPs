// @ts-check
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const wg = require('../src/main/world-gen');
const tools = require('../src/main/tools');
const craftUnity = require('../src/main/craft-unity');

test('toLocalMeters and bboxFromCenter compute metric coordinates around center', () => {
  const origin = wg.toLocalMeters(23.8583, 90.2667, 23.8583, 90.2667);
  assert.deepEqual(origin, { x: 0, z: 0 });

  const northEast = wg.toLocalMeters(23.867345, 90.27651, 23.8583, 90.2667);
  assert.ok(northEast.x > 900 && northEast.x < 1100, `expected ~1000m east, got ${northEast.x}`);
  assert.ok(northEast.z > 950 && northEast.z < 1050, `expected ~1000m north, got ${northEast.z}`);

  const bbox = wg.bboxFromCenter(23.8583, 90.2667, 1000);
  assert.ok(bbox.north > 23.8583 && bbox.south < 23.8583);
  assert.ok(bbox.east > 90.2667 && bbox.west < 90.2667);
  assert.equal(wg.slugifyPlace('Savar, Bangladesh!'), 'savar-bangladesh');
});

test('parseOverpassJson extracts roads, buildings, water, and landuse', () => {
  const sample = {
    elements: [
      { type: 'node', id: 1, lat: 23.8583, lon: 90.2667 },
      { type: 'node', id: 2, lat: 23.8593, lon: 90.2677 },
      { type: 'node', id: 3, lat: 23.8583, lon: 90.2677 },
      { type: 'node', id: 4, lat: 23.8593, lon: 90.2667 },
      { type: 'way', id: 10, nodes: [1, 2], tags: { highway: 'primary', name: 'Dhaka-Aricha Hwy' } },
      { type: 'way', id: 11, nodes: [1, 3, 2, 4, 1], tags: { building: 'yes', 'building:levels': '3', name: 'Bazar' } },
      { type: 'way', id: 12, nodes: [1, 4], tags: { waterway: 'river', name: 'Bangshi River' } },
      { type: 'way', id: 13, nodes: [1, 3, 2, 1], tags: { landuse: 'farmland' } },
    ],
  };

  const out = wg.parseOverpassJson(sample, 23.8583, 90.2667);
  assert.equal(out.roads.length, 1);
  assert.equal(out.roads[0].width, 10);
  assert.equal(out.roads[0].name, 'Dhaka-Aricha Hwy');

  assert.equal(out.buildings.length, 1);
  assert.equal(out.buildings[0].height, 9.6);
  assert.ok(out.buildings[0].size.x > 10 && out.buildings[0].size.z > 10);

  assert.equal(out.water.length, 1);
  assert.equal(out.water[0].width, 18);

  assert.equal(out.landuse.length, 1);
  assert.equal(out.landuse[0].kind, 'farmland');
});

test('buildHeightmap produces 16-bit little-endian Unity raw heightmap', () => {
  const hm = wg.buildHeightmap({
    resolution: 65,
    gridElevations: [
      [10, 20],
      [30, 50],
    ],
  });
  assert.equal(hm.resolution, 65);
  assert.equal(hm.rawBuffer.length, 65 * 65 * 2);
  assert.equal(hm.minElevation, 10);
  assert.equal(hm.maxElevation, 50);
  assert.ok(hm.rawBuffer.readUInt16LE(0) < hm.rawBuffer.readUInt16LE((65 * 65 - 1) * 2));
});

test('unity_world_gen tool prepares and writes world-data.json, heightmap.raw, and DropsWorldGenerator.cs', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-worldgen-'));
  try {
    const sampleOsm = JSON.stringify({
      elements: [
        { type: 'node', id: 1, lat: 23.8583, lon: 90.2667 },
        { type: 'node', id: 2, lat: 23.8588, lon: 90.2672 },
        { type: 'node', id: 3, lat: 23.8583, lon: 90.2672 },
        { type: 'way', id: 10, nodes: [1, 2], tags: { highway: 'residential', name: 'Main Rd' } },
        { type: 'way', id: 11, nodes: [1, 3, 2, 1], tags: { building: 'house' } },
      ],
    });

    assert.equal(tools.validate('unity_world_gen', { place: 'Savar', lat: 23.8583, lon: 90.2667, osm_json: sampleOsm }), null);

    const written = [];
    const ctx = {
      root: dir,
      signal: new AbortController().signal,
      readFiles: new Map(),
      snapshot: async () => {},
      onChange: (rel) => written.push(rel),
    };

    const prep = await tools.prepare(ctx, 'unity_world_gen', {
      place: 'Savar, Bangladesh',
      lat: 23.8583,
      lon: 90.2667,
      radius_meters: 500,
      resolution: 65,
      osm_json: sampleOsm,
    });
    assert.equal(prep.kind, 'edit');
    const out = await prep.run();
    assert.match(out, /1 roads, 1 buildings/);

    const jsonFile = path.join(dir, 'Assets', 'WorldData', 'savar-bangladesh', 'world-data.json');
    const rawFile = path.join(dir, 'Assets', 'WorldData', 'savar-bangladesh', 'heightmap.raw');
    const csFile = path.join(dir, 'Assets', 'Editor', 'DropsWorldGenerator.cs');
    assert.ok(fs.existsSync(jsonFile));
    assert.ok(fs.existsSync(rawFile));
    assert.ok(fs.existsSync(csFile));
    assert.equal(fs.statSync(rawFile).size, 65 * 65 * 2);

    const cs = fs.readFileSync(csFile, 'utf8');
    assert.match(cs, /DropsWorldGenerator/);
    assert.match(cs, /Universal Render Pipeline\/Lit/);
    assert.match(cs, /Assets\/WorldData\/savar-bangladesh/);

    await assert.rejects(
      () => tools.prepare(ctx, 'unity_world_gen', { place: 'Savar', lat: 23.8583, lon: 90.2667, output_dir: '../outside', osm_json: sampleOsm }),
      /outside the project root/i,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('craft-unity NOTES mentions unity_world_gen for real-world maps', () => {
  assert.match(craftUnity.NOTES, /unity_world_gen/);
});
