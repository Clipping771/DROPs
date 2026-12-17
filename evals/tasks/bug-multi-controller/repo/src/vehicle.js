function computeVehicleSteer(keys) {
  return (keys.KeyA || keys.ArrowLeft ? 1 : 0) - (keys.KeyD || keys.ArrowRight ? 1 : 0);
}
module.exports = { computeVehicleSteer };
