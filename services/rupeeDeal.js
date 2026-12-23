const Setting = require("../models/Setting");
const Menu = require("../models/Menu");
const { PRICING, RUPEE_DEAL } = require("../config/constants");
const { priceUnit } = require("./itemOptions");
const { fail, isObjectId } = require("../utils/http");

// The ₹1 item: once a bag reaches `from`, the customer can add one item from the
// admin's list for ₹1. One per order, and never together with a coupon. Set on the
// admin's ₹1 items page; there is no offer until items are picked and it's turned on.
const KEY = "rupeeDeal";
const TTL = 30 * 1000;
let cached; // { value, at }

// An item with sizes or a required choice can't be added in one tap.
const oneTap = (m) => !m.sizes?.length && !(m.options || []).some((g) => g.required);
const worthOf = (m) => priceUnit(m, { size: "", choices: [] }).unitPrice;

async function load() {
  if (cached && Date.now() - cached.at < TTL) return cached.value;
  const saved = (await Setting.findOne({ key: KEY }).lean())?.value || {};
  const value = {
    active: saved.active === true,
    from: Number(saved.from) || RUPEE_DEAL.from,
    items: Array.isArray(saved.items) ? saved.items.map(String) : [],
  };
  cached = { value, at: Date.now() };
  return value;
}

// The listed items as they are on the menu now, in the admin's order.
async function menuItems(ids) {
  if (!ids.length) return [];
  const found = new Map((await Menu.find({ _id: { $in: ids } }).lean()).map((m) => [String(m._id), m]));
  return ids.map((id) => found.get(id)).filter(Boolean);
}

// What customers can get right now, or null when there's no offer.
// `worth` is the item's usual price.
async function offer() {
  const { active, from, items } = await load();
  if (!active) return null;
  const list = (await menuItems(items)).filter((m) => m.isAvailable && oneTap(m));
  if (!list.length) return null;
  return {
    price: RUPEE_DEAL.price,
    from,
    items: list.map((m) => ({ _id: String(m._id), name: m.name, thumbnail: m.thumbnail, category: m.category, unit: m.unit || "", isVeg: m.isVeg, worth: worthOf(m) })),
  };
}

// The offer for one bag. `blocked` says why nothing can be picked yet: "coupon" or
// "subtotal" (add `toGo` more). `item` is the picked item's id when it goes with
// the order, and `line` its order line. A pick that can't be used is left out, or
// fails with `strict`.
async function forBag({ itemId, subtotal, hasCoupon, strict }) {
  const current = await offer();
  const blocked = !current ? null : hasCoupon ? "coupon" : subtotal < current.from ? "subtotal" : null;
  const picked = itemId && current && !blocked ? current.items.find((i) => i._id === String(itemId)) : null;
  if (itemId && !picked && strict) fail(409, `Your ₹${RUPEE_DEAL.price} item isn't available any more. Please review your order`);
  return {
    deal: current && { ...current, blocked, toGo: Math.max(0, Math.round((current.from - subtotal) * 100) / 100), item: picked?._id || null },
    line: picked && {
      menuItem: picked._id,
      name: picked.name,
      thumbnail: picked.thumbnail,
      category: picked.category,
      unitPrice: current.price,
      quantity: 1,
      choices: [],
      variant: "Offer item",
      deal: true,
      worth: picked.worth,
    },
  };
}

// For the admin's ₹1 items page: the rules, and each item with why it isn't being offered.
async function settings() {
  const { items, ...rules } = await load();
  return {
    ...rules,
    price: RUPEE_DEAL.price,
    maxItems: RUPEE_DEAL.maxItems,
    items: (await menuItems(items)).map((m) => ({
      _id: String(m._id),
      name: m.name,
      thumbnail: m.thumbnail,
      worth: m.finalPrice || m.price,
      problem: !oneTap(m) ? "Has sizes or a required choice" : !m.isAvailable ? "Sold out" : null,
    })),
  };
}

async function save({ active, from, items } = {}) {
  const amount = Number(from);
  if (!Number.isInteger(amount) || amount < PRICING.minOrder || amount > 100000) fail(400, `Enter a whole amount of ₹${PRICING.minOrder} or more`);
  if (!Array.isArray(items) || items.some((id) => !isObjectId(id))) fail(400, "Choose items from the menu");
  const ids = [...new Set(items)];
  if (ids.length > RUPEE_DEAL.maxItems) fail(400, `Choose at most ${RUPEE_DEAL.maxItems} items`);
  const found = await menuItems(ids);
  const wrong = found.find((m) => !oneTap(m));
  if (wrong) fail(400, `${wrong.name} has sizes or a required choice, so it can't be a ₹${RUPEE_DEAL.price} item`);
  if (active === true && !found.length) fail(400, "Choose at least one item before turning the offer on");
  const value = { active: active === true, from: amount, items: found.map((m) => String(m._id)) };
  await Setting.updateOne({ key: KEY }, { $set: { value } }, { upsert: true });
  cached = { value, at: Date.now() };
}

module.exports = { offer, forBag, settings, save };
