const Order = require("../models/Order");
const User = require("../models/User");
const CashHandover = require("../models/CashHandover");
const { handle, fail, isObjectId } = require("../utils/http");
const { withRider, onTheWay, heldByRider, toId, collectedVia } = require("../services/cash");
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
  const [held, coming, collected, handed, last, riders] = await Promise.all([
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
  ]);
  const comingBy = byRider(coming);
  const collectedBy = byRider(collected);
  const handedBy = byRider(handed);
  const lastBy = byRider(last);

  // Someone whose rider role was removed can still be holding cash; keep them listed.
  const known = new Set(riders.map((r) => r._id.toString()));
  const missing = [...held.keys()].filter((id) => !known.has(id));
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
      };
    })
    .sort((a, b) => b.inHand - a.inHand || b.onTheWay - a.onTheWay || a.name.localeCompare(b.name));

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

// UPI payments from the last week, for the admin to match against the bank statement.
const upiOrders = (riderId) =>
  Order.find({
    paymentMethod: "cod",
    deliveryStatus: "Delivered",
    deliveryPerson: toId(riderId),
    cashCollectedVia: "upi",
    deliveryDeliveredAt: { $gte: new Date(Date.now() - 7 * 86400000) },
  })
    .select("totalPrice deliveryDeliveredAt user")
    .populate("user", "name")
    .sort({ deliveryDeliveredAt: -1 });

const handoverHistory = (riderId) =>
  CashHandover.find({ rider: riderId }).populate("receivedBy", "name").sort({ createdAt: -1 }).limit(30);

// GET /api/admin/cash/:riderId -> cash orders not yet handed over, and past handovers
exports.getRider = handle(async (req, res) => {
  const rider = await findRider(req.params.riderId);
  const [orders, upi, handovers] = await Promise.all([pendingOrders(rider._id), upiOrders(rider._id), handoverHistory(rider._id)]);
  res.json({ success: true, rider, orders, upi, handovers });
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
  const [orders, upi, handovers] = await Promise.all([pendingOrders(rider._id), upiOrders(rider._id), handoverHistory(rider._id)]);
  res.status(201).json({
    success: true,
    message: claimed.length < ids.length ? `Recorded ${claimed.length} of ${ids.length} orders. The rest were already settled or paid by UPI` : "Cash received",
    handover,
    rider,
    orders,
    upi,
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
  const [rider, orders, upi, handovers] = await Promise.all([findRider(handover.rider.toString()), pendingOrders(handover.rider), upiOrders(handover.rider), handoverHistory(handover.rider)]);
  res.json({ success: true, message: "Handover undone. That cash is back with the rider", rider, orders, upi, handovers });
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
  if ((order.cashCollectedVia || "cash") !== via) {
    order.cashCollectedVia = via;
    order.history.push({ status: via === "upi" ? "Marked as paid by UPI" : "Marked as paid in cash", by: "admin" });
    await order.save();
    emitOrderUpdate(await loadOrder(order._id));
    emitCashUpdate(order.deliveryPerson);
  }
  const riderId = order.deliveryPerson;
  const [rider, orders, upi, handovers] = await Promise.all([riderId && findRider(riderId.toString()), riderId ? pendingOrders(riderId) : [], riderId ? upiOrders(riderId) : [], riderId ? handoverHistory(riderId) : []]);
  res.json({ success: true, message: via === "upi" ? "Marked as paid by UPI" : "Moved to the rider's cash", rider, orders, upi, handovers });
});
