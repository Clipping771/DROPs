function statusLabel(code) {
  if (code === 'pending') return 'Waiting';
  else if (code === 'running') return 'In Progress';
  else if (code === 'done') return 'Completed';
  else if (code === 'failed') return 'Failed';
  return 'Unknown';
}
module.exports = { statusLabel };
