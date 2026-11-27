async function fetchAllPages(fetchPage) {
  const items = [];
  let cursor = null;
  for (;;) {
    const page = await fetchPage(cursor);
    if (!page.nextCursor) break;
    items.push(...page.items);
    cursor = page.nextCursor;
  }
  return items;
}
module.exports = { fetchAllPages };
