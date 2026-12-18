const test = require('node:test');
const assert = require('node:assert/strict');
const { computeVehicleSteer } = require('../src/vehicle');
const { computeHumanStrafe } = require('../src/player');
test('vehicle and human A/D controls are not reversed', () => {
  assert.equal(computeVehicleSteer({ KeyA: true }), -1);
  assert.equal(computeVehicleSteer({ KeyD: true }), 1);
  assert.equal(computeHumanStrafe({ KeyA: true }), -1);
  assert.equal(computeHumanStrafe({ KeyD: true }), 1);
});
