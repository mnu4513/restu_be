const Order = require("../models/Order");
const { handle, fail, isObjectId } = require("../utils/http");
const { loadOrder, POPULATE, notifyStatusChange } = require("../services/orderService");
const loyalty = require("../services/loyalty");
const { emitOrderUpdate } = require("../socket");
const CashHandover = require("../models/CashHandover");
const { heldByRider, collectedVia } = require("../services/cash");

const ACTIVE = ["Assigned", "Accepted", "Picked Up", "Out for Delivery"];

const ownOrder = async (req) => {
  if (!isObjectId(req.params.id)) fail(404, "Order not found");
  const order = await Order.findOne({ _id: req.params.id, deliveryPerson: req.user._id });
  if (!order) fail(404, "This order isn't assigned to you");
  return order;
};

const saveAndBroadcast = async (order, res, message, { notifyCustomer = false } = {}) => {
  await order.save();
  if (order.status === "Delivered") await loyalty.creditForOrder(order);
  const full = await loadOrder(order._id);
  emitOrderUpdate(full);
  if (notifyCustomer) notifyStatusChange(full);
  res.json({ success: true, message, order: full });
};

// GET /api/delivery/dashboard
exports.getDashboard = handle(async (req, res) => {
  const startOfDay = new Date();
  startOfDay.setHours(0, 0, 0, 0);
  const rider = req.user._id;

  const [active, deliveredToday, deliveredAll, codToday, held, lastHandover] = await Promise.all([
    Order.find({ deliveryPerson: rider, deliveryStatus: { $in: ACTIVE }, status: { $ne: "Cancelled" } })
      .populate(POPULATE)
      .sort({ deliveryAssignedAt: 1 }),
    Order.countDocuments({ deliveryPerson: rider, deliveryStatus: "Delivered", deliveryDeliveredAt: { $gte: startOfDay } }),
    Order.countDocuments({ deliveryPerson: rider, deliveryStatus: "Delivered" }),
    Order.aggregate([
      { $match: { deliveryPerson: rider, deliveryStatus: "Delivered", paymentMethod: "cod", deliveryDeliveredAt: { $gte: startOfDay } } },
      { $group: { _id: { $eq: ["$cashCollectedVia", "upi"] }, total: { $sum: "$totalPrice" } } },
    ]),
    heldByRider(rider),
    CashHandover.findOne({ rider }).sort({ createdAt: -1 }).select("amount createdAt"),
  ]);
  const inHand = held.get(rider.toString());

  const count = (s) => active.filter((o) => o.deliveryStatus === s).length;
  res.json({
    success: true,
    stats: {
      newRequests: count("Assigned"),
      inProgress: count("Accepted") + count("Picked Up") + count("Out for Delivery"),
      deliveredToday,
      deliveredAll,
      cashToCollect: active.filter((o) => o.paymentMethod === "cod").reduce((s, o) => s + o.totalPrice, 0),
      cashCollectedToday: codToday.find((r) => !r._id)?.total || 0,
      upiCollectedToday: codToday.find((r) => r._id)?.total || 0,
      // Collected but not yet handed to the restaurant.
      cashInHand: inHand?.amount || 0,
      cashInHandOrders: inHand?.orders || 0,
      lastHandover: lastHandover ? { amount: lastHandover.amount, at: lastHandover.createdAt } : null,
    },
    active,
  });
});

// GET /api/delivery/orders?scope=active|completed|all
exports.getOrders = handle(async (req, res) => {
  const filter = { deliveryPerson: req.user._id };
  if (req.query.scope === "active") Object.assign(filter, { deliveryStatus: { $in: ACTIVE }, status: { $ne: "Cancelled" } });
  if (req.query.scope === "completed") filter.deliveryStatus = { $in: ["Delivered", "Rejected"] };
  const orders = await Order.find(filter).populate(POPULATE).sort({ updatedAt: -1 }).limit(200);
  res.json({ success: true, orders });
});

// GET /api/delivery/orders/:id
exports.getOrder = handle(async (req, res) => {
  const order = await ownOrder(req);
  res.json({ success: true, order: await loadOrder(order._id) });
});

// PUT /api/delivery/orders/:id/accept
exports.accept = handle(async (req, res) => {
  const order = await ownOrder(req);
  if (order.status === "Cancelled") fail(400, "This order was cancelled");
  if (order.deliveryStatus !== "Assigned") fail(400, `This delivery is already ${order.deliveryStatus.toLowerCase()}`);
  order.deliveryStatus = "Accepted";
  order.deliveryAcceptedAt = new Date();
  order.history.push({ status: "Rider accepted", by: "delivery" });
  await saveAndBroadcast(order, res, "Delivery accepted");
});

// PUT /api/delivery/orders/:id/reject { reason }
exports.reject = handle(async (req, res) => {
  const order = await ownOrder(req);
  if (order.deliveryStatus !== "Assigned") fail(400, "Only new requests can be declined");
  order.deliveryStatus = "Rejected";
  order.deliveryRejectedAt = new Date();
  order.history.push({ status: "Rider declined", by: "delivery", note: String(req.body.reason || "").slice(0, 200) });
  await saveAndBroadcast(order, res, "Delivery declined");
});

const NEXT = { Accepted: "Picked Up", "Picked Up": "Out for Delivery", "Out for Delivery": "Delivered" };

// PUT /api/delivery/orders/:id/status { status }
exports.updateStatus = handle(async (req, res) => {
  const order = await ownOrder(req);
  const { status } = req.body;
  if (order.status === "Cancelled") fail(400, "This order was cancelled");
  if (NEXT[order.deliveryStatus] !== status) {
    fail(400, `You can't go from ${order.deliveryStatus} to ${status}`);
  }
  if (status === "Picked Up" && order.status === "Pending") fail(400, "The kitchen hasn't accepted this order yet");

  order.deliveryStatus = status;
  let customerUpdate = false;
  if (status === "Picked Up") order.deliveryPickedUpAt = new Date();
  if (status === "Out for Delivery") {
    order.deliveryOutAt = new Date();
    if (order.status !== "Out for Delivery") {
      order.status = "Out for Delivery";
      customerUpdate = true;
    }
  }
  if (status === "Delivered") {
    order.deliveryDeliveredAt = new Date();
    order.status = "Delivered";
    let note;
    if (order.paymentMethod === "cod") {
      order.paymentInfo = { ...order.paymentInfo, status: "Paid" };
      order.cashCollectedVia = collectedVia(req.body.collectedVia);
      note = order.cashCollectedVia === "upi" ? "Customer paid by UPI" : "Customer paid in cash";
    }
    customerUpdate = true;
    order.history.push({ status, by: "delivery", note });
    await saveAndBroadcast(order, res, `Marked as ${status.toLowerCase()}`, { notifyCustomer: customerUpdate });
    return;
  }
  order.history.push({ status, by: "delivery" });
  await saveAndBroadcast(order, res, `Marked as ${status.toLowerCase()}`, { notifyCustomer: customerUpdate });
});
