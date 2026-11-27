function topoSort(graph) {
  const visited = new Set();
  const out = [];
  function dfs(n) {
    if (visited.has(n)) return;
    visited.add(n);
    for (const dep of graph[n] || []) dfs(dep);
    out.push(n);
  }
  for (const k of Object.keys(graph)) dfs(k);
  return out;
}
module.exports = { topoSort };
