const Order = require("../models/Order");
const { handle, fail, isObjectId } = require("../utils/http");
const { loadOrder, POPULATE, notifyStatusChange } = require("../services/orderService");
const loyalty = require("../services/loyalty");
const { emitOrderUpdate } = require("../socket");
const CashHandover = require("../models/CashHandover");
const { heldByRider, collectedVia, upiToCheck } = require("../services/cash");
const upi = require("../services/upi");
const { FAILED_DELIVERY_REASONS } = require("../config/constants");
const riderLocation = require("../services/riderLocation");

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

  const [active, deliveredToday, deliveredAll, codToday, held, lastHandover, unchecked] = await Promise.all([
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
    Order.aggregate([{ $match: upiToCheck(rider) }, { $group: { _id: null, amount: { $sum: "$totalPrice" }, orders: { $sum: 1 } } }]),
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
      // Paid to the restaurant's own UPI ID; the restaurant hasn't checked them yet.
      upiToCheck: Math.round((unchecked[0]?.amount || 0) * 100) / 100,
      upiToCheckOrders: unchecked[0]?.orders || 0,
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

// How a cash-on-delivery customer paid. A payment Razorpay confirmed always wins, so
// a QR payment counts even if the rider picked something else. "UPI" without one
// needs the UPI reference, and the restaurant checks it.
async function recordCollection(order, { collectedVia: picked, upiRef }) {
  if (await upi.checkUpi(order)) {
    order.cashCollectedVia = "upi";
    return "Customer paid by UPI, confirmed by Razorpay";
  }
  let note;
  if (collectedVia(picked) === "upi") {
    if (!upiRef) {
      fail(400, "Razorpay hasn't confirmed a UPI payment for this order. Wait for the QR payment, or enter the UPI reference if they paid the restaurant's UPI ID");
    }
    const reference = await upi.directReference(Order, order, upiRef);
    order.cashCollectedVia = "upi";
    order.upiPayment = { via: "direct", status: "pending", reference, paidAt: new Date() };
    note = `Customer paid by UPI to the restaurant (UPI ref ${reference}). Restaurant to check`;
  } else {
    order.cashCollectedVia = "cash";
    note = "Customer paid in cash";
  }
  // The QR and link must not take money for an order that is settled another way.
  await upi.closeRequest(order.upiRequest);
  return note;
}

const collectable = (order) => {
  if (order.paymentMethod !== "cod") fail(400, "This order was already paid online");
  if (order.status === "Cancelled") fail(400, "This order was cancelled");
  if (order.deliveryStatus === "Delivered") fail(400, "This order is already delivered");
  if (!["Picked Up", "Out for Delivery"].includes(order.deliveryStatus)) fail(400, "Pick up the order first");
};

// POST /api/delivery/orders/:id/upi -> the UPI QR (and link) for the customer to pay
exports.requestUpi = handle(async (req, res) => {
  const order = await ownOrder(req);
  collectable(order);
  if (await upi.checkUpi(order)) {
    await order.save();
    emitOrderUpdate(await loadOrder(order._id));
    return res.json({ success: true, paid: true, upi: upi.plain(order.upiRequest) });
  }
  res.json({ success: true, paid: false, upi: await upi.requestUpi(order) });
});

// GET /api/delivery/orders/:id/upi -> has the customer paid yet?
exports.checkUpi = handle(async (req, res) => {
  const order = await ownOrder(req);
  const before = upi.isVerified(order);
  const paid = await upi.checkUpi(order);
  if (paid && !before) {
    await order.save();
    emitOrderUpdate(await loadOrder(order._id));
  }
  res.json({ success: true, paid, upi: upi.plain(order.upiRequest), reference: paid ? order.upiPayment.reference : null });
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
    order.riderLocation = undefined;
    order.status = "Delivered";
    let note;
    if (order.paymentMethod === "cod") {
      note = await recordCollection(order, req.body);
      order.set("paymentInfo.status", "Paid");
    }
    customerUpdate = true;
    order.history.push({ status, by: "delivery", note });
    await saveAndBroadcast(order, res, `Marked as ${status.toLowerCase()}`, { notifyCustomer: customerUpdate });
    return;
  }
  order.history.push({ status, by: "delivery" });
  await saveAndBroadcast(order, res, `Marked as ${status.toLowerCase()}`, { notifyCustomer: customerUpdate });
});

// PUT /api/delivery/orders/:id/failed { reason, note? } - the rider couldn't hand
// it over. The order waits for an admin, who decides whether the customer pays.
exports.reportFailed = handle(async (req, res) => {
  const order = await ownOrder(req);
  if (["Cancelled", "Delivered"].includes(order.status)) fail(400, "This order is already closed");
  if (!["Picked Up", "Out for Delivery"].includes(order.deliveryStatus)) fail(400, "Pick up the order first");
  const reason = String(req.body.reason || "");
  if (!FAILED_DELIVERY_REASONS[reason]) fail(400, "Say why you couldn't deliver it");
  if (order.paymentMethod === "cod" && (await upi.checkUpi(order))) {
    await order.save();
    fail(400, "Razorpay shows the customer paid by UPI. Mark the order as delivered");
  }
  const note = String(req.body.note || "").trim().slice(0, 200);
  order.deliveryStatus = "Failed";
  order.riderLocation = undefined;
  order.deliveryFailure = { reason, note, at: new Date() };
  if (order.paymentMethod === "cod") await upi.closeRequest(order.upiRequest);
  order.history.push({ status: "Delivery failed", by: "delivery", note: [FAILED_DELIVERY_REASONS[reason], note].filter(Boolean).join(": ") });
  await saveAndBroadcast(order, res, "Reported. Bring the order back to the restaurant");
});

// PUT /api/delivery/location { lat, lng, accuracy?, heading? } - from the rider app
// while carrying an order. { sharing: false } means no order needs it now.
exports.updateLocation = handle(async (req, res) => {
  res.json({ success: true, ...(await riderLocation.update(req.user, req.body)) });
});
