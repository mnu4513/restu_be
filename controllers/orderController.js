const Order = require("../models/Order");
const { handle, fail, isObjectId } = require("../utils/http");
const { CANCEL_WINDOW_MINUTES } = require("../config/constants");
const { createOrder, quoteItems, addressFor, loadOrder, POPULATE, notifyStatusChange } = require("../services/orderService");
const { emitOrderUpdate } = require("../socket");
const { refundIfPaid } = require("../services/payments");
const loyalty = require("../services/loyalty");
const dues = require("../services/dues");
const coupons = require("../services/coupons");
const ratings = require("../services/ratings");
const hours = require("../services/hours");
const { SHARING } = require("../services/riderLocation");
const { generateInvoiceBuffer } = require("../utils/generateInvoice");

// POST /api/order/quote { items, usePoints, addressId?, paymentMethod?, coupon?, dealItem? } -> server-side prices for the bag.
// `deal` is the ₹1 item offer for this bag, and dealItem the item picked from it.
// `store` says whether online ordering is open right now.
// paymentMethod "cod" prices without the pay-online offer (default "online"); `offer`
// says what paying online saves.
// With a signed-in customer's addressId, delivery is priced by distance; `delivery`
// says whether that address can be delivered to.
exports.quote = handle(async (req, res) => {
  const address = req.user && req.body.addressId ? await addressFor(req.user._id, req.body.addressId) : null;
  const paymentMethod = req.body.paymentMethod === "cod" ? "cod" : "online";
  const { items, ...totals } = await quoteItems(req.body.items, { user: req.user, usePoints: req.body.usePoints, address, paymentMethod, coupon: req.body.coupon, dealItem: req.body.dealItem });
  if (totals.coupon) delete totals.coupon.id;
  res.json({ success: true, items, ...totals, store: await hours.status() });
});

// POST /api/order  { items, addressId, note, usePoints, coupon?, dealItem? }  - cash on delivery
exports.placeCodOrder = handle(async (req, res) => {
  await hours.assertOpen();
  const order = await createOrder({
    user: req.user,
    items: req.body.items,
    addressId: req.body.addressId,
    note: req.body.note,
    paymentMethod: "cod",
    paymentInfo: { status: "Pending" },
    usePoints: req.body.usePoints === true,
    coupon: req.body.coupon || undefined,
    dealItem: req.body.dealItem || undefined,
  });
  res.status(201).json({ success: true, order });
});

// GET /api/order/my
exports.getMyOrders = handle(async (req, res) => {
  const orders = await Order.find({ user: req.user._id, channel: { $ne: "counter" } }).populate(POPULATE).sort({ createdAt: -1 }).limit(100);
  res.json({ success: true, orders });
});

// GET /api/order/:id
exports.getMyOrder = handle(async (req, res) => {
  if (!isObjectId(req.params.id)) fail(404, "Order not found");
  const order = await loadOrder(req.params.id);
  if (!order || order.user?._id.toString() !== req.user._id.toString()) fail(404, "Order not found");
  // The rider's position is shared only while they're bringing this order.
  if (!SHARING.includes(order.deliveryStatus) || ["Delivered", "Cancelled"].includes(order.status)) order.riderLocation = undefined;
  const win = ratings.windowFor(order);
  res.json({
    success: true,
    order,
    ratings: win ? await ratings.forOrder(order._id) : {},
    canRate: Boolean(win?.open),
  });
});

// PUT /api/order/:id/ratings { ratings: [{ menuItem, stars }] } - stars for dishes in a delivered order
exports.rateOrder = handle(async (req, res) => {
  if (!isObjectId(req.params.id)) fail(404, "Order not found");
  const order = await Order.findOne({ _id: req.params.id, user: req.user._id });
  if (!order) fail(404, "Order not found");
  res.json({ success: true, ratings: await ratings.rate(order, req.user, req.body.ratings) });
});

// PUT /api/order/:id/cancel - only while Pending and within the cancel window
exports.cancelOrder = handle(async (req, res) => {
  if (!isObjectId(req.params.id)) fail(404, "Order not found");
  const order = await Order.findOne({ _id: req.params.id, user: req.user._id });
  if (!order) fail(404, "Order not found");
  if (order.status !== "Pending") fail(400, "This order is already being prepared and can't be cancelled");
  const minutes = (Date.now() - order.createdAt.getTime()) / 60000;
  if (minutes > CANCEL_WINDOW_MINUTES) {
    fail(400, `Orders can only be cancelled within ${CANCEL_WINDOW_MINUTES} minutes of placing them`);
  }
  order.status = "Cancelled";
  order.history.push({ status: "Cancelled", by: "customer", note: String(req.body.reason || "").trim().slice(0, 200) || "Cancelled by customer" });
  await refundIfPaid(order, "customer");
  await order.save();
  await loyalty.restoreForOrder(order);
  await dues.reopen(order._id);
  await coupons.release(order._id);
  const full = await loadOrder(order._id);
  emitOrderUpdate(full);
  notifyStatusChange(full);
  res.json({ success: true, order: full });
});

// GET /api/order/:id/invoice -> PDF (the order's customer, an admin or staff)
exports.getInvoice = handle(async (req, res) => {
  if (!isObjectId(req.params.id)) fail(404, "Order not found");
  const order = await loadOrder(req.params.id);
  const owner = order && order.user?._id.toString() === req.user._id.toString();
  if (!order || (!owner && !["admin", "staff"].includes(req.user.role))) fail(404, "Order not found");
  const pdf = await generateInvoiceBuffer(order);
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `inline; filename="invoice-${order._id.toString().slice(-6).toUpperCase()}.pdf"`);
  res.send(pdf);
});
