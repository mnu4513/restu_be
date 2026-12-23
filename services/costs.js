const Menu = require("../models/Menu");
const { fail } = require("../utils/http");

// What products cost to make or buy, for the profit figures. Only admins may see it:
// Menu.costs and Order.costs are left out of every query that doesn't ask for them,
// and only the admin menu and the profit report do. Never put a cost inside `sizes`
// or `items`: those go out to customers, staff and riders with their orders.

const round2 = (n) => Math.round(n * 100) / 100;
const ITEM = "item"; // the key for a product without sizes; sizes go by their id

// null: not entered.
function amount(value) {
  if (value === undefined || value === null || value === "") return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 100000) fail(400, "A cost is an amount of ₹0 or more");
  return round2(n);
}

const sent = (body) => body.cost !== undefined || (Array.isArray(body.sizes) && body.sizes.some((s) => s?.cost !== undefined));

// Puts the costs an admin sent ({ cost } or { sizes: [{ cost }] }) on a product whose
// other fields are already set. Without any, the saved costs stay.
function apply(item, body, user) {
  if (!sent(body)) return;
  if (user.role !== "admin") fail(403, "Only an admin can set what an item costs");
  const costs = new Map();
  if (item.category === "food" && item.sizes.length) {
    item.sizes.forEach((s, i) => {
      const cost = amount(body.sizes?.[i]?.cost);
      if (cost !== null) costs.set(String(s._id), cost);
    });
  } else {
    const cost = amount(body.cost);
    if (cost !== null) costs.set(ITEM, cost);
  }
  item.costs = costs;
}

// What one unit of an order line costs, from a product's (lean) costs. null: not entered.
const unitCost = (costs, line) => costs?.[line.size?.id ? String(line.size.id) : ITEM] ?? null;

// Costs by product id. Leave out `ids` for every product that has one.
async function byProduct(ids) {
  const found = await Menu.find(ids ? { _id: { $in: ids } } : { costs: { $exists: true } }).select("costs").lean();
  return new Map(found.map((m) => [String(m._id), m.costs]));
}

// The unit cost of each line of a new order, to keep with it so later changes don't
// rewrite past profit. A problem here must not stop the sale: the report then uses
// the product's cost at that time.
async function forLines(items) {
  try {
    const costs = await byProduct(items.map((i) => i.menuItem));
    return items.map((i) => unitCost(costs.get(String(i.menuItem)), i));
  } catch (err) {
    console.error("Costs not saved with the order:", err.message);
    return undefined;
  }
}

module.exports = { apply, unitCost, byProduct, forLines };
