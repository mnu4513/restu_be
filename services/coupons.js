const Coupon = require("../models/Coupon");
const CouponUse = require("../models/CouponUse");
const Order = require("../models/Order");
const { fail } = require("../utils/http");

const round2 = (n) => Math.round(n * 100) / 100;
const rupees = (n) => `₹${Number(n).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
const normalize = (code) => String(code || "").trim().toUpperCase().replace(/\s+/g, "");

const discountOf = (coupon, subtotal) =>
  round2(
    coupon.type === "flat"
      ? Math.min(coupon.value, subtotal)
      : Math.min((subtotal * coupon.value) / 100, coupon.maxDiscount || Infinity)
  );

// What the coupon takes off this bag, or a 400 that says why it can't be used.
// -> { coupon, discount }
async function evaluate(code, { user, subtotal, paymentMethod, now = new Date() }) {
  const clean = normalize(code);
  if (!/^[A-Z0-9]{3,20}$/.test(clean)) fail(400, "That code isn't valid");
  if (!user || user.role !== "user") fail(400, "Sign in to use a coupon");
  const coupon = await Coupon.findOne({ code: clean });
  if (!coupon || !coupon.active) fail(400, `${clean} isn't a valid code`);
  if (coupon.startsAt && coupon.startsAt > now) fail(400, `${clean} isn't active yet`);
  if (coupon.expiresAt && coupon.expiresAt <= now) fail(400, `${clean} has expired`);
  if (coupon.usageLimit && coupon.usedCount >= coupon.usageLimit) fail(400, `${clean} has been fully used`);
  if (coupon.onlineOnly && paymentMethod === "cod") fail(400, `${clean} works only when you pay online`);
  if (subtotal < (coupon.minOrder || 0)) fail(400, `Add items worth ${rupees(round2(coupon.minOrder - subtotal))} more to use ${clean}`);
  const used = await CouponUse.countDocuments({ coupon: coupon._id, user: user._id });
  if (used >= coupon.perUser) fail(400, coupon.perUser === 1 ? `You've already used ${clean}` : `You've used ${clean} ${coupon.perUser} times already`);
  if (coupon.firstOrderOnly) {
    const before = await Order.exists({ user: user._id, channel: { $ne: "counter" }, status: { $ne: "Cancelled" } });
    if (before) fail(400, `${clean} is for your first order only`);
  }
  return { coupon, discount: discountOf(coupon, subtotal) };
}

// Takes one use for this order. Counted atomically, so the last use can't go
// to two orders. Undo with release(orderId).
async function claim(couponId, user, orderId, discount) {
  const taken = await Coupon.findOneAndUpdate(
    { _id: couponId, active: true, $or: [{ usageLimit: null }, { $expr: { $lt: ["$usedCount", "$usageLimit"] } }] },
    { $inc: { usedCount: 1, discountGiven: discount } },
    { new: true }
  );
  if (!taken) fail(409, "That coupon was just used up. Please review your order");
  const undo = () => Coupon.updateOne({ _id: couponId }, { $inc: { usedCount: -1, discountGiven: -discount } });
  // The lowest free use number (a cancelled order leaves a gap).
  const usedNs = new Set((await CouponUse.find({ coupon: couponId, user: user._id }).select("n").lean()).map((u) => u.n));
  let n = 1;
  while (usedNs.has(n)) n += 1;
  if (n > taken.perUser) {
    await undo();
    fail(409, `You've already used ${taken.code}`);
  }
  try {
    await CouponUse.create({ coupon: couponId, user: user._id, order: orderId, n, discount });
  } catch (err) {
    await undo();
    if (err.code === 11000) fail(409, `You've already used ${taken.code}`);
    throw err;
  }
}

// A cancelled (or never saved) order gives its use back.
async function release(orderId) {
  const use = await CouponUse.findOneAndDelete({ order: orderId });
  if (use) await Coupon.updateOne({ _id: use.coupon }, { $inc: { usedCount: -1, discountGiven: -use.discount } });
}

module.exports = { evaluate, claim, release, normalize, discountOf };
