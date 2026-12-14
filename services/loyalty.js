const mongoose = require("mongoose");
const Points = require("../models/Points");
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

// Credits the points an order earned. Safe to call more than once.
async function creditForOrder(order) {
  if (!order.pointsEarned || order.status !== "Delivered") return null;
  try {
    return await Points.create({
      user: order.user?._id || order.user,
      kind: "earn",
      points: order.pointsEarned,
      remaining: order.pointsEarned,
      expiresAt: addDays(new Date(), LOYALTY.earnValidDays),
      order: order._id,
      note: "Earned on a delivered order",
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

const LABELS = {
  welcome: "Welcome bonus",
  earn: "Earned on order",
  redeem: "Used on order",
  restore: "Returned from cancelled order",
  adjust: "Adjusted by the restaurant",
};

async function summary(userId) {
  const now = new Date();
  const [total, soon, rows] = await Promise.all([
    balance(userId),
    Points.find({ ...liveCredit(userId, now), expiresAt: { $gt: now, $lte: addDays(now, 3) } }).lean(),
    Points.find({ user: toId(userId) }).sort({ createdAt: -1 }).limit(100).populate("order", "_id").lean(),
  ]);
  const nextExpiry = await Points.findOne(liveCredit(userId, now)).sort({ expiresAt: 1 }).lean();
  return {
    balance: total,
    expiringSoon: soon.reduce((s, l) => s + l.remaining, 0),
    nextExpiry: nextExpiry ? { points: nextExpiry.remaining, at: nextExpiry.expiresAt } : null,
    history: rows.map((r) => ({
      _id: r._id,
      kind: r.kind,
      label: r.note && r.kind === "adjust" ? r.note : LABELS[r.kind],
      points: r.points,
      at: r.createdAt,
      order: r.order?._id || null,
      expiresAt: r.points > 0 ? r.expiresAt : null,
      remaining: r.points > 0 ? r.remaining : null,
      expired: r.points > 0 && r.remaining > 0 && r.expiresAt <= now ? r.remaining : 0,
    })),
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
  maxRedeemable,
  redeem,
  restoreForOrder,
  creditForOrder,
  grantWelcome,
  adjust,
  summary,
};
