function paginate(items, page = 1, pageSize = 10) {
  const start = page * pageSize;
  return items.slice(start, start + pageSize);
}
module.exports = { paginate };
