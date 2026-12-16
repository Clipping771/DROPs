// Vehicle steering: A/ArrowLeft should steer left (-1), D/ArrowRight should steer right (+1).
function computeVehicleSteer(keys) {
  return (keys.KeyA || keys.ArrowLeft ? 1 : 0) - (keys.KeyD || keys.ArrowRight ? 1 : 0);
}

module.exports = { computeVehicleSteer };
