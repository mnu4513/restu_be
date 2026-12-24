const Rating = require("../models/Rating");
const Menu = require("../models/Menu");
const menuCache = require("./menuCache");
const { RATINGS } = require("../config/constants");
const { fail, isObjectId } = require("../utils/http");

// Rating window for a delivered online order, or null if it can't be rated.
function windowFor(order) {
  if (order.status !== "Delivered" || order.channel === "counter") return null;
  const deliveredAt = order.deliveryDeliveredAt || order.updatedAt;
  const until = new Date(new Date(deliveredAt).getTime() + RATINGS.windowDays * 86400000);
  return { until, open: until > new Date() };
}

// { "<menuItemId>": stars } for one order.
async function forOrder(orderId) {
  const list = await Rating.find({ order: orderId }).select("menuItem stars").lean();
  return Object.fromEntries(list.map((r) => [String(r.menuItem), r.stars]));
}

// Saves or changes the customer's stars for dishes in their delivered order:
// [{ menuItem, stars }]. Keeps each dish's sum and count in step.
async function rate(order, user, list) {
  if (String(order.user?._id || order.user) !== String(user._id)) fail(404, "Order not found");
  const win = windowFor(order);
  if (!win) fail(400, "You can rate an order once it's delivered");
  if (!win.open) fail(400, `Orders can be rated within ${RATINGS.windowDays} days of delivery`);
  if (!Array.isArray(list) || !list.length || list.length > 50) fail(400, "Choose stars for at least one dish");
  const inOrder = new Set(order.items.map((i) => String(i.menuItem?._id || i.menuItem)));
  for (const r of list) {
    const id = String(r?.menuItem || "");
    const stars = Number(r?.stars);
    if (!isObjectId(id) || !inOrder.has(id)) fail(400, "You can only rate dishes from this order");
    if (!Number.isInteger(stars) || stars < 1 || stars > 5) fail(400, "Ratings are 1 to 5 stars");
    const before = await Rating.findOneAndUpdate(
      { order: order._id, menuItem: id },
      { $set: { stars, user: user._id } },
      { upsert: true, new: false }
    );
    const diff = before ? stars - before.stars : stars;
    if (diff || !before) await Menu.updateOne({ _id: id }, { $inc: { "rating.sum": diff, "rating.count": before ? 0 : 1 } });
  }
  menuCache.clear();
  return forOrder(order._id);
}

module.exports = { rate, forOrder, windowFor };
