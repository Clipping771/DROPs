function enrichOrders(orders, products) {
  return orders.map((o) => {
    const p = products.find((x) => x.id === o.productId);
    return { ...o, productName: p ? p.name : 'Unknown', total: p ? p.price * o.qty : 0 };
  });
}
module.exports = { enrichOrders };
