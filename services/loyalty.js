const mongoose = require("mongoose");
const Points = require("../models/Points");
const Order = require("../models/Order");
const { LOYALTY } = require("../config/constants");
const { fail } = require("../utils/http");

const DAY = 24 * 60 * 60 * 1000;
const addDays = (date, days) => new Date(new Date(date).getTime() + days * DAY);
const toId = (id) => new mongoose.Types.ObjectId(String(id));
const liveCredit = (userId, now = new Date()) => ({ user: toId(userId), remaining: { $gt: 0 }, expiresAt: { $gt: now } });

async function balance(userId) {
  if (!userId) return 0;
  const [row] = await Points.aggregate([{ $match: liveCredit(userId) }, { $group: { _id: null, total: { $sum: "$remaining" } } }]);
  return row?.total || 0;
}

// Points an order earns on delivery: a share of what was actually paid for
// the items (points spent don't earn points), by category.
function pointsToEarn(items, subtotal, pointsRedeemed = 0) {
  if (!subtotal || subtotal < LOYALTY.earnAbove) return 0;
  const byCategory = { food: 0, store: 0 };
  for (const i of items) byCategory[i.category === "store" ? "store" : "food"] += i.unitPrice * i.quantity;
  const raw = (byCategory.food * LOYALTY.earnPercent.food + byCategory.store * LOYALTY.earnPercent.store) / 100;
  const paidShare = Math.max(0, subtotal - pointsRedeemed) / subtotal;
  return Math.floor(raw * paidShare + 1e-9);
}

// Cashback for paying online, in points: a share of what was paid for the items
// (points spent don't earn cashback). 0 below its threshold.
function cashbackFor(subtotal, pointsRedeemed = 0) {
  const { percent, from } = LOYALTY.cashback;
  if (percent <= 0 || subtotal < from) return 0;
  return Math.floor(((subtotal - pointsRedeemed) * percent) / 100 + 1e-9);
}

const maxRedeemable = (subtotal, available) =>
  Math.max(0, Math.min(Math.floor(available), Math.floor((subtotal * LOYALTY.maxRedeemPercent) / 100)));

// Takes `points` from the user's live credits, soonest expiry first. Each lot
// is decremented atomically, so two checkouts can't spend the same points.
async function consume(userId, points) {
  const taken = [];
  let need = points;
  for (let attempt = 0; need > 0 && attempt < 5; attempt++) {
    const lots = await Points.find(liveCredit(userId)).sort({ expiresAt: 1, _id: 1 }).lean();
    if (!lots.length) break;
    for (const lot of lots) {
      if (need <= 0) break;
      const take = Math.min(lot.remaining, need);
      const res = await Points.updateOne({ _id: lot._id, remaining: { $gte: take } }, { $inc: { remaining: -take } });
      if (res.modifiedCount) {
        taken.push({ lot: lot._id, points: take });
        need -= take;
      }
    }
  }
  if (need > 0) {
    await giveBack(taken);
    return null;
  }
  return taken;
}

const giveBack = (taken) =>
  Promise.all(taken.map((t) => Points.updateOne({ _id: t.lot }, { $inc: { remaining: t.points } })));

// Spends points on an order. Throws 409 if the balance is no longer enough.
async function redeem(userId, points, orderId) {
  if (!points) return null;
  const consumed = await consume(userId, points);
  if (!consumed) fail(409, "Your points balance changed. Please review your order and try again");
  try {
    return await Points.create({ user: userId, kind: "redeem", points: -points, order: orderId, consumed, note: "Used on an order" });
  } catch (err) {
    await giveBack(consumed);
    throw err;
  }
}

// Undoes `redeem` when an order didn't go ahead (cancelled or failed to save).
// The points come back as one credit valid for at least LOYALTY.restoreMinDays.
async function restoreForOrder(order) {
  const spent = await Points.findOneAndUpdate(
    { order: order._id, kind: "redeem", restored: { $ne: true } },
    { $set: { restored: true } }
  );
  if (!spent) return 0;
  const lots = await Points.find({ _id: { $in: spent.consumed.map((c) => c.lot) } }, "expiresAt").lean();
  const latest = Math.max(...lots.map((l) => new Date(l.expiresAt).getTime()), 0);
  const points = -spent.points;
  try {
    await Points.create({
      user: spent.user,
      kind: "restore",
      points,
      remaining: points,
      expiresAt: new Date(Math.max(latest, addDays(new Date(), LOYALTY.restoreMinDays).getTime())),
      order: order._id,
      note: "Returned from a cancelled order",
    });
  } catch (err) {
    if (err.code !== 11000) throw err; // already restored
  }
  return points;
}

// Orders that count toward the milestone bonus: delivered online orders whose
// items total reaches the points threshold.
const milestoneOrders = (userId) => ({
  user: toId(userId),
  status: "Delivered",
  channel: { $ne: "counter" },
  subtotal: { $gte: LOYALTY.earnAbove },
});

const ordinal = (n) => {
  const s = n % 100 >= 11 && n % 100 <= 13 ? "th" : { 1: "st", 2: "nd", 3: "rd" }[n % 10] || "th";
  return `${n}${s}`;
};

// Gives the bonus when a delivered order completes another set of
// LOYALTY.milestoneEvery orders. Each milestone is given once (unique index).
async function creditMilestone(order) {
  const every = LOYALTY.milestoneEvery;
  if (!every || !LOYALTY.milestonePoints || order.channel === "counter" || order.status !== "Delivered") return null;
  if ((order.subtotal || 0) < LOYALTY.earnAbove) return null;
  const userId = order.user?._id || order.user;
  const done = await Order.countDocuments(milestoneOrders(userId));
  const milestone = Math.floor(done / every);
  if (milestone < 1) return null;
  try {
    return await Points.create({
      user: userId,
      kind: "milestone",
      milestone,
      points: LOYALTY.milestonePoints,
      remaining: LOYALTY.milestonePoints,
      expiresAt: addDays(new Date(), LOYALTY.milestoneValidDays),
      order: order._id,
      note: `Bonus for your ${ordinal(milestone * every)} order`,
    });
  } catch (err) {
    if (err.code === 11000) return null;
    throw err;
  }
}

async function creditCashback(order) {
  if (!order.cashback) return null;
  try {
    return await Points.create({
      user: order.user?._id || order.user,
      kind: "cashback",
      points: order.cashback,
      remaining: order.cashback,
      expiresAt: addDays(new Date(), LOYALTY.cashback.validDays),
      order: order._id,
      note: "Cashback for paying online",
    });
  } catch (err) {
    if (err.code === 11000) return null;
    throw err;
  }
}

// Credits the points and cashback an order earned, and any milestone bonus. Safe to
// call more than once.
async function creditForOrder(order) {
  if (order.status !== "Delivered") return null;
  await creditCashback(order).catch((err) => console.error("Cashback failed:", err.message));
  await creditMilestone(order).catch((err) => console.error("Milestone bonus failed:", err.message));
  if (!order.pointsEarned) return null;
  try {
    return await Points.create({
      user: order.user?._id || order.user,
      kind: "earn",
      points: order.pointsEarned,
      remaining: order.pointsEarned,
      expiresAt: addDays(new Date(), LOYALTY.earnValidDays),
      order: order._id,
      note: order.channel === "counter" ? "Earned on an in-store purchase" : "Earned on a delivered order",
    });
  } catch (err) {
    if (err.code === 11000) return null;
    throw err;
  }
}

async function grantWelcome(user) {
  if (!LOYALTY.welcomeBonus) return null;
  try {
    return await Points.create({
      user: user._id,
      kind: "welcome",
      points: LOYALTY.welcomeBonus,
      remaining: LOYALTY.welcomeBonus,
      expiresAt: addDays(user.createdAt || new Date(), LOYALTY.welcomeValidDays),
      note: "Welcome bonus",
    });
  } catch (err) {
    if (err.code === 11000) return null;
    throw err;
  }
}

// Admin correction: add points (valid for `days`) or take them away.
async function adjust(userId, points, note, adminId, days = LOYALTY.earnValidDays) {
  points = Math.trunc(Number(points));
  if (!points || Math.abs(points) > 100000) fail(400, "Enter a number of points");
  if (points > 0) {
    return Points.create({ user: userId, kind: "adjust", points, remaining: points, expiresAt: addDays(new Date(), days), note, by: adminId });
  }
  const available = await balance(userId);
  const take = Math.min(-points, available);
  if (!take) fail(400, "This customer has no points to remove");
  const consumed = await consume(userId, take);
  if (!consumed) fail(409, "The balance changed, please try again");
  return Points.create({ user: userId, kind: "adjust", points: -take, consumed, note, by: adminId });
}

// Takes back the points an order earned, when a counter bill is cancelled after
// they were credited. Only what is still unspent can be taken. Safe to repeat.
async function revokeForOrder(order, byId) {
  const lot = await Points.findOne({ order: order._id, kind: "earn" });
  if (!lot || !lot.remaining) return 0;
  const take = lot.remaining;
  const res = await Points.updateOne({ _id: lot._id, remaining: take }, { $set: { remaining: 0 } });
  if (!res.modifiedCount) return revokeForOrder(order, byId); // spent meanwhile; look again
  try {
    await Points.create({
      user: lot.user,
      kind: "adjust",
      points: -take,
      consumed: [{ lot: lot._id, points: take }],
      order: order._id,
      note: "Taken back: in-store bill cancelled",
      by: byId,
    });
  } catch (err) {
    await Points.updateOne({ _id: lot._id }, { $inc: { remaining: take } });
    if (err.code === 11000) return 0;
    throw err;
  }
  return take;
}

const LABELS = {
  welcome: "Welcome bonus",
  earn: "Earned on order",
  redeem: "Used on order",
  restore: "Returned from cancelled order",
  adjust: "Adjusted by the restaurant",
  milestone: "Order milestone bonus",
  cashback: "Cashback on order",
};

async function summary(userId) {
  const now = new Date();
  const [total, soon, rows] = await Promise.all([
    balance(userId),
    Points.find({ ...liveCredit(userId, now), expiresAt: { $gt: now, $lte: addDays(now, 3) } }).lean(),
    Points.find({ user: toId(userId) }).sort({ createdAt: -1 }).limit(100).populate("order", "_id channel").lean(),
  ]);
  const nextExpiry = await Points.findOne(liveCredit(userId, now)).sort({ expiresAt: 1 }).lean();
  const every = LOYALTY.milestoneEvery;
  const counted = every ? await Order.countDocuments(milestoneOrders(userId)) : 0;
  return {
    balance: total,
    expiringSoon: soon.reduce((s, l) => s + l.remaining, 0),
    nextExpiry: nextExpiry ? { points: nextExpiry.remaining, at: nextExpiry.expiresAt } : null,
    history: rows.map((r) => ({
      _id: r._id,
      kind: r.kind,
      label: r.note && (r.kind === "adjust" || r.kind === "milestone" || (r.kind === "earn" && r.order?.channel === "counter")) ? r.note : LABELS[r.kind],
      points: r.points,
      at: r.createdAt,
      // In-store bills have no order page for the customer.
      order: r.order?.channel === "counter" ? null : r.order?._id || null,
      expiresAt: r.points > 0 ? r.expiresAt : null,
      remaining: r.points > 0 ? r.remaining : null,
      expired: r.points > 0 && r.remaining > 0 && r.expiresAt <= now ? r.remaining : 0,
    })),
    // Progress toward the next milestone bonus.
    milestone: every ? { every, points: LOYALTY.milestonePoints, counted, next: (Math.floor(counted / every) + 1) * every, toGo: every - (counted % every) } : null,
    rules: LOYALTY,
  };
}

// Balances for several users at once (admin people list).
async function balances(userIds) {
  const rows = await Points.aggregate([
    { $match: { user: { $in: userIds.map(toId) }, remaining: { $gt: 0 }, expiresAt: { $gt: new Date() } } },
    { $group: { _id: "$user", total: { $sum: "$remaining" } } },
  ]);
  return new Map(rows.map((r) => [r._id.toString(), r.total]));
}

module.exports = {
  balance,
  balances,
  pointsToEarn,
  cashbackFor,
  maxRedeemable,
  redeem,
  restoreForOrder,
  creditForOrder,
  revokeForOrder,
  grantWelcome,
  adjust,
  summary,
};
