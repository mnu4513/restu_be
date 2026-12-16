const router = require("express").Router();
const crypto = require("crypto");
const Order = require("../models/Order");
const { protect, customer } = require("../middleware/authMiddleware");
const { handle, fail } = require("../utils/http");
const { quoteItems, addressFor, createOrder, loadOrder } = require("../services/orderService");
const { APP_NAME } = require("../config/constants");

const { razorpay, toPaise } = require("../services/payments");

const requireRazorpay = (_req, _res, next) =>
  razorpay ? next() : next(Object.assign(new Error("Online payment isn't set up"), { status: 503 }));

// POST /api/payment/create-order { items, addressId, usePoints } - the amount is always worked out here
router.post("/create-order", protect, customer, requireRazorpay, handle(async (req, res) => {
  const address = await addressFor(req.user._id, req.body.addressId);
  const { totalPrice, pointsRedeemed } = await quoteItems(req.body.items, {
    user: req.user,
    usePoints: req.body.usePoints === true,
    address,
    strict: true,
  });
  const rp = await razorpay.orders.create({
    amount: toPaise(totalPrice),
    currency: "INR",
    receipt: `rcpt_${Date.now()}`,
    notes: { userId: req.user._id.toString(), points: String(pointsRedeemed || 0) },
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
  const points = Number(rp.notes?.points) || 0;

  try {
    const address = await addressFor(req.user._id, req.body.addressId);
    const { totalPrice } = await quoteItems(req.body.items, { user: req.user, usePoints: points, address, strict: true });
    if (rp.amount_paid < toPaise(totalPrice)) fail(409, "Prices changed while you were paying");
    const order = await createOrder({
      user: req.user,
      items: req.body.items,
      addressId: req.body.addressId,
      note: req.body.note,
      paymentMethod: "online",
      paymentInfo: { orderId, paymentId, signature, status: "Paid" },
      usePoints: points,
    });
    res.status(201).json({ success: true, order });
  } catch (err) {
    // The customer has paid but no order was made: give the money back.
    const saved = await Order.exists({ "paymentInfo.orderId": orderId }).catch(() => true);
    if (!saved && rp.amount_paid > 0) {
      try {
        await razorpay.payments.refund(paymentId, { amount: rp.amount_paid, notes: { reason: "order not placed" } });
        err.message = `${err.message}. Your payment has been refunded and should reach you in 5–7 working days.`;
      } catch (refundErr) {
        if (!/fully refunded/i.test(refundErr?.error?.description || "")) {
          console.error(`💸 Could not refund ${paymentId}:`, refundErr?.error?.description || refundErr?.message || refundErr);
          err.message = `${err.message}. Please contact us with payment id ${paymentId} for a refund.`;
        }
      }
    }
    throw err;
  }
}));

module.exports = router;
