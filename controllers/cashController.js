const Order = require("../models/Order");
const User = require("../models/User");
const CashHandover = require("../models/CashHandover");
const { handle, fail, isObjectId } = require("../utils/http");
const { withRider, onTheWay, heldByRider, upiToCheck, toId, collectedVia } = require("../services/cash");
const upi = require("../services/upi");
const { emitCashUpdate, emitOrderUpdate } = require("../socket");
const { loadOrder } = require("../services/orderService");

const startOfDay = () => {
  const x = new Date();
  x.setHours(0, 0, 0, 0);
  return x;
};
const round2 = (n) => Math.round(n * 100) / 100;
const byRider = (rows) => new Map(rows.map((r) => [r._id.toString(), r]));

// GET /api/admin/cash -> every rider's cash position
exports.getSummary = handle(async (_req, res) => {
  const today = startOfDay();
  const [held, coming, collected, handed, last, riders, unchecked] = await Promise.all([
    heldByRider(),
    Order.aggregate([{ $match: onTheWay() }, { $group: { _id: "$deliveryPerson", amount: { $sum: "$totalPrice" }, orders: { $sum: 1 } } }]),
    Order.aggregate([
      { $match: { paymentMethod: "cod", deliveryStatus: "Delivered", deliveryPerson: { $ne: null }, deliveryDeliveredAt: { $gte: today } } },
      {
        $group: {
          _id: "$deliveryPerson",
          amount: { $sum: { $cond: [{ $eq: ["$cashCollectedVia", "upi"] }, 0, "$totalPrice"] } },
          upi: { $sum: { $cond: [{ $eq: ["$cashCollectedVia", "upi"] }, "$totalPrice", 0] } },
        },
      },
    ]),
    CashHandover.aggregate([{ $match: { createdAt: { $gte: today } } }, { $group: { _id: "$rider", amount: { $sum: "$amount" } } }]),
    CashHandover.aggregate([{ $sort: { createdAt: -1 } }, { $group: { _id: "$rider", amount: { $first: "$amount" }, at: { $first: "$createdAt" } } }]),
    User.find({ role: "delivery" }).select("name number isActive role"),
    Order.aggregate([{ $match: upiToCheck() }, { $group: { _id: "$deliveryPerson", amount: { $sum: "$totalPrice" }, orders: { $sum: 1 } } }]),
  ]);
  const uncheckedBy = byRider(unchecked);
  const comingBy = byRider(coming);
  const collectedBy = byRider(collected);
  const handedBy = byRider(handed);
  const lastBy = byRider(last);

  // Someone whose rider role was removed can still be holding cash; keep them listed.
  const known = new Set(riders.map((r) => r._id.toString()));
  const missing = [...new Set([...held.keys(), ...uncheckedBy.keys()])].filter((id) => !known.has(id));
  if (missing.length) riders.push(...(await User.find({ _id: { $in: missing } }).select("name number isActive role")));

  const list = riders
    .map((r) => {
      const id = r._id.toString();
      const h = held.get(id);
      return {
        _id: r._id,
        name: r.name,
        number: r.number,
        isActive: r.isActive !== false,
        isRider: r.role === "delivery",
        inHand: round2(h?.amount || 0),
        inHandOrders: h?.orders || 0,
        oldestAt: h?.oldestAt || null,
        onTheWay: round2(comingBy.get(id)?.amount || 0),
        onTheWayOrders: comingBy.get(id)?.orders || 0,
        collectedToday: round2(collectedBy.get(id)?.amount || 0),
        upiToday: round2(collectedBy.get(id)?.upi || 0),
        handedOverToday: round2(handedBy.get(id)?.amount || 0),
        lastHandover: lastBy.get(id) ? { amount: lastBy.get(id).amount, at: lastBy.get(id).at } : null,
        upiToCheck: round2(uncheckedBy.get(id)?.amount || 0),
        upiToCheckOrders: uncheckedBy.get(id)?.orders || 0,
      };
    })
    .sort((a, b) => b.inHand - a.inHand || b.upiToCheck - a.upiToCheck || b.onTheWay - a.onTheWay || a.name.localeCompare(b.name));

  const sum = (k) => round2(list.reduce((s, r) => s + r[k], 0));
  res.json({
    success: true,
    totals: {
      inHand: sum("inHand"),
      ridersHolding: list.filter((r) => r.inHand > 0).length,
      onTheWay: sum("onTheWay"),
      collectedToday: sum("collectedToday"),
      upiToday: sum("upiToday"),
      handedOverToday: sum("handedOverToday"),
      upiToCheck: sum("upiToCheck"),
      upiToCheckOrders: list.reduce((s, r) => s + r.upiToCheckOrders, 0),
    },
    riders: list,
  });
});

const findRider = async (id) => {
  if (!isObjectId(id)) fail(404, "Rider not found");
  const rider = await User.findById(id).select("name number role isActive");
  if (!rider) fail(404, "Rider not found");
  return rider;
};

const pendingOrders = (riderId) =>
  Order.find(withRider(riderId))
    .select("totalPrice deliveryDeliveredAt createdAt user deliveryAddress.addressLine deliveryAddress.city")
    .populate("user", "name")
    .sort({ deliveryDeliveredAt: 1 });

// UPI payments still to check (however old), plus the last week's confirmed ones.
const upiOrders = (riderId) =>
  Order.find({
    paymentMethod: "cod",
    deliveryStatus: "Delivered",
    deliveryPerson: toId(riderId),
    cashCollectedVia: "upi",
    $or: [{ "upiPayment.status": { $ne: "verified" } }, { deliveryDeliveredAt: { $gte: new Date(Date.now() - 7 * 86400000) } }],
  })
    .select("totalPrice deliveryDeliveredAt user upiPayment")
    .populate("user", "name")
    .populate("upiPayment.checkedBy", "name")
    .sort({ deliveryDeliveredAt: -1 })
    .limit(200);

const handoverHistory = (riderId) =>
  CashHandover.find({ rider: riderId }).populate("receivedBy", "name").sort({ createdAt: -1 }).limit(30);

// GET /api/admin/cash/:riderId -> cash orders not yet handed over, and past handovers
exports.getRider = handle(async (req, res) => {
  const rider = await findRider(req.params.riderId);
  const [orders, upiList, handovers] = await Promise.all([pendingOrders(rider._id), upiOrders(rider._id), handoverHistory(rider._id)]);
  res.json({ success: true, rider, orders, upi: upiList, handovers });
});

// POST /api/admin/cash/:riderId/handover { orderIds, note } -> the admin received cash for these orders
exports.recordHandover = handle(async (req, res) => {
  const rider = await findRider(req.params.riderId);
  const ids = [...new Set((Array.isArray(req.body.orderIds) ? req.body.orderIds : []).map(String))];
  if (ids.length === 0) fail(400, "Choose the orders the rider paid for");
  if (!ids.every(isObjectId)) fail(400, "An order in the list is invalid");

  const handover = new CashHandover({
    rider: rider._id,
    amount: 0,
    receivedBy: req.user._id,
    note: String(req.body.note || "").trim().slice(0, 200),
  });
  // Claim the orders in one write so two admins can't record the same cash twice.
  const now = new Date();
  const claim = await Order.updateMany(
    { ...withRider(rider._id), _id: { $in: ids.map(toId) } },
    { $set: { cashHandover: handover._id, cashHandedOverAt: now } }
  );
  if (claim.modifiedCount === 0) fail(409, "Nothing to hand over for those orders: they are already settled or were paid by UPI. Refresh to see the latest");

  const claimed = await Order.find({ cashHandover: handover._id }).select("totalPrice");
  handover.orders = claimed.map((o) => o._id);
  handover.amount = round2(claimed.reduce((s, o) => s + (o.totalPrice || 0), 0));
  try {
    await handover.save();
  } catch (err) {
    await Order.updateMany({ cashHandover: handover._id }, { $set: { cashHandover: null, cashHandedOverAt: null } });
    throw err;
  }

  emitCashUpdate(rider._id);
  const [orders, upiList, handovers] = await Promise.all([pendingOrders(rider._id), upiOrders(rider._id), handoverHistory(rider._id)]);
  res.status(201).json({
    success: true,
    message: claimed.length < ids.length ? `Recorded ${claimed.length} of ${ids.length} orders. The rest were already settled or paid by UPI` : "Cash received",
    handover,
    rider,
    orders,
    upi: upiList,
    handovers,
  });
});

// DELETE /api/admin/cash/handovers/:id -> undo a handover recorded by mistake
exports.undoHandover = handle(async (req, res) => {
  if (!isObjectId(req.params.id)) fail(404, "Handover not found");
  const handover = await CashHandover.findById(req.params.id);
  if (!handover) fail(404, "Handover not found");
  await Order.updateMany({ cashHandover: handover._id }, { $set: { cashHandover: null, cashHandedOverAt: null } });
  await handover.deleteOne();

  emitCashUpdate(handover.rider);
  const [rider, orders, upiList, handovers] = await Promise.all([findRider(handover.rider.toString()), pendingOrders(handover.rider), upiOrders(handover.rider), handoverHistory(handover.rider)]);
  res.json({ success: true, message: "Handover undone. That cash is back with the rider", rider, orders, upi: upiList, handovers });
});

// PUT /api/admin/cash/orders/:id/collected-via { collectedVia: "cash" | "upi" }
// Corrects how a customer paid, e.g. a UPI payment that never reached the account.
exports.setCollectedVia = handle(async (req, res) => {
  if (!isObjectId(req.params.id)) fail(404, "Order not found");
  if (!["cash", "upi"].includes(req.body.collectedVia)) fail(400, "Choose cash or UPI");
  const order = await Order.findById(req.params.id);
  if (!order) fail(404, "Order not found");
  if (order.paymentMethod !== "cod" || order.deliveryStatus !== "Delivered") fail(400, "Only delivered cash-on-delivery orders have a payment mode");
  if (order.cashHandover) fail(400, "This cash was already handed over. Undo that handover first");
  const via = collectedVia(req.body.collectedVia);
  if (via === "cash" && order.upiPayment?.via === "razorpay" && upi.isVerified(order)) {
    fail(400, "Razorpay confirmed this UPI payment, so the money is already in your account");
  }
  if ((order.cashCollectedVia || "cash") !== via) {
    order.cashCollectedVia = via;
    if (via === "upi") order.upiPayment = { via: "admin", status: "verified", checkedBy: req.user._id, checkedAt: new Date(), paidAt: order.deliveryDeliveredAt };
    else if (order.upiPayment?.via) order.upiPayment = { ...order.upiPayment.toObject(), status: "rejected", checkedBy: req.user._id, checkedAt: new Date() };
    order.history.push({ status: via === "upi" ? "Marked as paid by UPI" : "Marked as paid in cash", by: "admin" });
    await order.save();
    emitOrderUpdate(await loadOrder(order._id));
    emitCashUpdate(order.deliveryPerson);
  }
  const riderId = order.deliveryPerson;
  const [rider, orders, upiList, handovers] = await Promise.all([riderId && findRider(riderId.toString()), riderId ? pendingOrders(riderId) : [], riderId ? upiOrders(riderId) : [], riderId ? handoverHistory(riderId) : []]);
  res.json({ success: true, message: via === "upi" ? "Marked as paid by UPI" : "Moved to the rider's cash", rider, orders, upi: upiList, handovers });
});

// PUT /api/admin/cash/orders/:id/upi-check { received: true | false }
// The admin checked a UPI payment against the bank statement. Not received means
// the rider owes that money in cash.
exports.checkUpiPayment = handle(async (req, res) => {
  if (!isObjectId(req.params.id)) fail(404, "Order not found");
  if (typeof req.body.received !== "boolean") fail(400, "Say whether the payment was received");
  const order = await Order.findById(req.params.id);
  if (!order) fail(404, "Order not found");
  if (order.paymentMethod !== "cod" || order.deliveryStatus !== "Delivered" || order.cashCollectedVia !== "upi") {
    fail(400, "This order isn't a delivered UPI payment");
  }
  if (upi.isVerified(order)) fail(400, "This UPI payment is already confirmed");

  let message;
  if (await upi.checkUpi(order)) {
    message = "Razorpay confirms this payment";
  } else if (req.body.received) {
    order.upiPayment = { ...(order.upiPayment?.toObject?.() || {}), via: order.upiPayment?.via || "direct", status: "verified", checkedBy: req.user._id, checkedAt: new Date() };
    order.history.push({ status: order.status, by: "admin", note: "UPI payment found in the restaurant's account" });
    message = "Marked as received";
  } else {
    order.cashCollectedVia = "cash";
    order.upiPayment = { ...(order.upiPayment?.toObject?.() || {}), via: order.upiPayment?.via || "direct", status: "rejected", checkedBy: req.user._id, checkedAt: new Date() };
    order.history.push({ status: order.status, by: "admin", note: "UPI payment not found in the restaurant's account. Moved to the rider's cash" });
    message = "Not received: the rider now owes this in cash";
  }
  await order.save();
  emitOrderUpdate(await loadOrder(order._id));
  emitCashUpdate(order.deliveryPerson);

  const riderId = order.deliveryPerson;
  const [rider, orders, upiList, handovers] = await Promise.all([riderId && findRider(riderId.toString()), riderId ? pendingOrders(riderId) : [], riderId ? upiOrders(riderId) : [], riderId ? handoverHistory(riderId) : []]);
  res.json({ success: true, message, rider, orders, upi: upiList, handovers });
});
