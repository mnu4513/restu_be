const router = require("express").Router();
const crypto = require("crypto");
const Razorpay = require("razorpay");
const Order = require("../models/Order");
const { protect, customer } = require("../middleware/authMiddleware");
const { handle, fail } = require("../utils/http");
const { quoteItems, createOrder, loadOrder } = require("../services/orderService");
const { APP_NAME } = require("../config/constants");

const razorpay =
  process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET
    ? new Razorpay({ key_id: process.env.RAZORPAY_KEY_ID, key_secret: process.env.RAZORPAY_KEY_SECRET })
    : null;

const requireRazorpay = (_req, _res, next) =>
  razorpay ? next() : next(Object.assign(new Error("Online payment isn't set up"), { status: 503 }));

const toPaise = (rupees) => Math.round(rupees * 100);

// POST /api/payment/create-order { items } - the amount is always worked out here
router.post("/create-order", protect, customer, requireRazorpay, handle(async (req, res) => {
  const { totalPrice } = await quoteItems(req.body.items);
  const rp = await razorpay.orders.create({
    amount: toPaise(totalPrice),
    currency: "INR",
    receipt: `rcpt_${Date.now()}`,
    notes: { userId: req.user._id.toString() },
  });
  res.json({
    success: true,
    id: rp.id,
    amount: rp.amount,
    currency: rp.currency,
    key: process.env.RAZORPAY_KEY_ID,
    name: APP_NAME,
  });
}));

// POST /api/payment/verify { razorpay_order_id, razorpay_payment_id, razorpay_signature, items, addressId, note }
router.post("/verify", protect, customer, requireRazorpay, handle(async (req, res) => {
  const { razorpay_order_id: orderId, razorpay_payment_id: paymentId, razorpay_signature: signature } = req.body;
  if (!orderId || !paymentId || !signature) fail(400, "Payment details are missing");

  const expected = crypto
    .createHmac("sha256", process.env.RAZORPAY_KEY_SECRET)
    .update(`${orderId}|${paymentId}`)
    .digest("hex");
  const ok = expected.length === String(signature).length &&
    crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(String(signature)));
  if (!ok) fail(400, "We couldn't verify this payment");

  // The same payment may be confirmed twice (e.g. a retried request).
  const existing = await Order.findOne({ "paymentInfo.orderId": orderId });
  if (existing) return res.json({ success: true, order: await loadOrder(existing._id) });

  const rp = await razorpay.orders.fetch(orderId);
  if (rp.notes?.userId !== req.user._id.toString()) fail(400, "This payment belongs to another account");
  const { totalPrice } = await quoteItems(req.body.items);
  if (rp.amount_paid < toPaise(totalPrice)) {
    fail(409, "Prices changed while you were paying. Please contact us and we'll sort it out");
  }

  const order = await createOrder({
    user: req.user,
    items: req.body.items,
    addressId: req.body.addressId,
    note: req.body.note,
    paymentMethod: "online",
    paymentInfo: { orderId, paymentId, signature, status: "Paid" },
  });
  res.status(201).json({ success: true, order });
}));

module.exports = router;
