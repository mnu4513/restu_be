const Menu = require("../models/Menu");
const Order = require("../models/Order");
const rupeeDeal = require("./rupeeDeal");
const { isObjectId } = require("../utils/http");

// Items to offer next to a bag. In this order:
//   1. items that cover `gap`, what's missing to the next offer, on their own
//   2. what this customer buys often
//   3. what others buy together with the items in the bag, then what sells most
//   4. when orders don't say enough: featured, then the cheapest of the same category
// Only a handful of items leaves the server, however long the menu is.
const COUNT = 10;
const COVERS = 3;
const COVER_RANGE = 150; // a covering item costs at most this much more than the gap
const OWN_FIRST = 5; // then others get a turn before the rest of the customer's own
const OWN_ORDERS = 30;
const RECENT = { orders: 500, days: 60, ttl: 10 * 60 * 1000 };
const FIELDS = "name thumbnail price discount finalPrice category unit isVeg isFeatured";
let cached; // { baskets, sold, at }

// The different items of an order (the ₹1 item was given, not chosen for itself).
const basketOf = (order) => [...new Set((order.items || []).filter((i) => i.menuItem && !i.deal).map((i) => String(i.menuItem)))];
const tally = (baskets) => {
  const n = new Map();
  for (const b of baskets) for (const id of b) n.set(id, (n.get(id) || 0) + 1);
  return n;
};
const baskets = async (filter, limit) =>
  (await Order.find({ ...filter, status: { $ne: "Cancelled" } }).sort({ createdAt: -1 }).limit(limit).select("items.menuItem items.deal").lean()).map(basketOf);

// Everyone's latest orders, looked up at most every RECENT.ttl.
async function recent() {
  if (cached && Date.now() - cached.at < RECENT.ttl) return cached;
  const list = await baskets({ createdAt: { $gte: new Date(Date.now() - RECENT.days * 864e5) } }, RECENT.orders);
  cached = { baskets: list, sold: tally(list), at: Date.now() };
  return cached;
}

// -> [{ ...item, reaches, again }]: `reaches` covers the gap, `again` was bought before.
async function forBag({ bag = [], gap = 0, user } = {}) {
  const ids = [...new Set(bag)].filter(isObjectId).slice(0, 50);
  const inBag = new Set(ids);
  const [everyone, own, bagItems, deal] = await Promise.all([
    recent(),
    user?.role === "user" ? baskets({ user: user._id }, OWN_ORDERS).then(tally) : new Map(),
    Menu.find({ _id: { $in: ids } }).select("category").lean(),
    rupeeDeal.offer(),
  ]);
  const skip = [...ids, ...(deal?.items || []).map((i) => i._id)];
  // Added in one tap, so nothing with sizes or options.
  const simple = { isAvailable: true, "sizes.0": { $exists: false }, "options.0": { $exists: false } };
  const find = (filter) => Menu.find({ ...simple, ...filter }).select(FIELDS);

  const alongside = everyone.baskets.filter((b) => b.some((id) => inBag.has(id)));
  const together = tally(alongside);
  const most = Math.max(1, ...everyone.sold.values());
  // Once could be chance, so "bought together" counts from the second time.
  const others = (id) => (together.get(id) >= 2 ? (2 * together.get(id)) / alongside.length : 0) + (everyone.sold.get(id) || 0) / most;
  const score = (id) => 3 * (own.get(id) || 0) + others(id);

  const ranked = [...new Set([...own.keys(), ...everyone.sold.keys()])].filter((id) => !skip.includes(id)).sort((a, b) => score(b) - score(a)).slice(0, 60);
  const [known, near] = await Promise.all([
    find({ _id: { $in: ranked } }).lean(),
    gap > 0 ? find({ _id: { $nin: skip }, finalPrice: { $gte: gap, $lte: gap + COVER_RANGE } }).lean() : [],
  ]);

  const shopping = new Set(bagItems.map((m) => m.category));
  const picked = new Map();
  const take = (list, reaches = false) => {
    for (const m of list) if (picked.size < COUNT && !picked.has(String(m._id))) picked.set(String(m._id), { ...m, reaches, again: own.has(String(m._id)) });
  };
  const byRank = (a, b) =>
    score(String(b._id)) - score(String(a._id)) || shopping.has(b.category) - shopping.has(a.category) || Boolean(b.isFeatured) - Boolean(a.isFeatured) || a.finalPrice - b.finalPrice;
  take(near.sort(byRank).slice(0, COVERS), true);
  known.sort(byRank);
  const mine = known.filter((m) => own.has(String(m._id)));
  take(mine.slice(0, OWN_FIRST));
  take(known.filter((m) => !own.has(String(m._id))));
  take(mine);
  if (picked.size < COUNT) {
    const more = { _id: { $nin: [...skip, ...picked.keys()] } };
    if (shopping.size) more.category = { $in: [...shopping] };
    take(await find(more).sort({ isFeatured: -1, finalPrice: 1 }).limit(COUNT).lean());
  }
  return [...picked.values()];
}

module.exports = { forBag };
