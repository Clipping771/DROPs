const test = require('node:test');
const assert = require('node:assert/strict');
const { computeVehicleSteer } = require('../src/vehicle');
const { computeHumanStrafe } = require('../src/player');

test('vehicle steering: A steers left (-1) and D steers right (+1)', () => {
  assert.equal(computeVehicleSteer({ KeyA: true }), -1);
  assert.equal(computeVehicleSteer({ ArrowLeft: true }), -1);
  assert.equal(computeVehicleSteer({ KeyD: true }), 1);
  assert.equal(computeVehicleSteer({ ArrowRight: true }), 1);
});

test('on-foot human controls: A strafes left (-1) and D strafes right (+1)', () => {
  assert.equal(computeHumanStrafe({ KeyA: true }), -1);
  assert.equal(computeHumanStrafe({ ArrowLeft: true }), -1);
  assert.equal(computeHumanStrafe({ KeyD: true }), 1);
  assert.equal(computeHumanStrafe({ ArrowRight: true }), 1);
});
