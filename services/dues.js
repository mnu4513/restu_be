const Due = require("../models/Due");
const User = require("../models/User");
// The last 6 characters of an id, as customers see order numbers.
const shortId = (id) => String(id).slice(-6).toUpperCase();

const round2 = (n) => Math.round(n * 100) / 100;

// Food wasted on an order the customer refused or cancelled late: the kitchen
// items (pantry goes back on the shelf), plus the delivery fee once a rider set out.
function wasteChargeFor(order, { dispatched }) {
  const kitchen = (order.items || []).filter((i) => i.category !== "store").reduce((s, i) => s + i.unitPrice * i.quantity, 0);
  return round2(kitchen + (dispatched ? order.deliveryFee || 0 : 0));
}

// What a customer owes from earlier wasted orders.
async function openFor(userId) {
  if (!userId) return { amount: 0, dues: [] };
  const dues = await Due.find({ user: userId, status: "open" }).sort({ createdAt: 1 }).lean();
  return {
    amount: round2(dues.reduce((s, d) => s + d.amount, 0)),
    dues: dues.map((d) => ({ _id: d._id, order: d.order, amount: d.amount, reason: d.reason, at: d.createdAt })),
  };
}

// Moves every open due onto a new order (atomically, so two checkouts can't both
// collect the same due) and returns the amount collected.
async function claim(userId, orderId) {
  const open = await Due.find({ user: userId, status: "open" }).select("_id").lean();
  if (!open.length) return 0;
  await Due.updateMany({ _id: { $in: open.map((d) => d._id) }, status: "open" }, { $set: { status: "paid", paidOrder: orderId } });
  const taken = await Due.find({ paidOrder: orderId }).lean();
  return round2(taken.reduce((s, d) => s + d.amount, 0));
}

// The order that was to collect the dues didn't go ahead: they are owed again.
const reopen = (orderId) => Due.updateMany({ paidOrder: orderId, status: "paid" }, { $set: { status: "open", paidOrder: null } });

// Charges the customer for a wasted cash-on-delivery order and turns cash on
// delivery off for them. Safe to call twice for one order.
async function chargeCod(order, { amount, reason, by }) {
  const userId = order.user?._id || order.user;
  if (amount > 0) {
    try {
      await Due.create({ user: userId, order: order._id, amount, reason, by });
    } catch (err) {
      if (err.code !== 11000) throw err;
    }
  }
  await User.updateOne(
    { _id: userId },
    { $set: { cod: { blocked: true, reason: `${reason} (order #${shortId(order._id)})`, order: order._id, at: new Date() } } }
  );
}

// Charges for the food wasted on an order the customer is cancelling through
// their fault (the caller cancels and saves it). Cash on delivery: the charge is
// added to their next order and cash on delivery is turned off. Paid online: the
// refund leaves out the charge. Returns the charge.
async function chargeForWaste(order, { reason, dispatched, by }) {
  const { refundIfPaid } = require("./payments");
  const amount = Math.min(wasteChargeFor(order, { dispatched }), order.subtotal + (order.deliveryFee || 0));
  order.wasteCharge = amount;
  const paid = order.paymentInfo?.status === "Paid" && !!order.paymentInfo?.paymentId;
  if (order.paymentMethod === "cod" && !paid) await chargeCod(order, { amount, reason, by });
  else await refundIfPaid(order, "admin", { amount: order.totalPrice - amount });
  return amount;
}

// Admin: cancel what a customer owes.
const waiveAll = (userId, by) => Due.updateMany({ user: userId, status: "open" }, { $set: { status: "waived", by } });

// Someone whose account was deleted signed up again: they still owe what they owed.
const moveTo = (userId, fromIds) => Due.updateMany({ user: { $in: fromIds }, status: "open" }, { $set: { user: userId } });

module.exports = { wasteChargeFor, chargeForWaste, openFor, claim, reopen, chargeCod, waiveAll, moveTo };
