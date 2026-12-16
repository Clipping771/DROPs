// On-foot human strafe/movement: A/ArrowLeft should move left (-1), D/ArrowRight should move right (+1).
function computeHumanStrafe(keys) {
  return (keys.KeyA || keys.ArrowLeft ? 1 : 0) - (keys.KeyD || keys.ArrowRight ? 1 : 0);
}

module.exports = { computeHumanStrafe };
