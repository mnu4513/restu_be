const router = require("express").Router();
const crypto = require("crypto");
const Order = require("../models/Order");
const PaymentClaim = require("../models/PaymentClaim");
const { protect, customer } = require("../middleware/authMiddleware");
const { handle, fail } = require("../utils/http");
const { quoteItems, addressFor, createOrder, loadOrder } = require("../services/orderService");
const { APP_NAME } = require("../config/constants");
const hours = require("../services/hours");
const { normalize: normalizeCoupon } = require("../services/coupons");

const { razorpay, toPaise } = require("../services/payments");

const requireRazorpay = (_req, _res, next) =>
  razorpay ? next() : next(Object.assign(new Error("Online payment isn't set up"), { status: 503 }));

// POST /api/payment/create-order { items, addressId, usePoints, coupon?, dealItem? } - the amount is always worked out here.
// The coupon, points and ₹1 item are kept on the Razorpay order, so /verify prices it the same way.
router.post("/create-order", protect, customer, requireRazorpay, handle(async (req, res) => {
  await hours.assertOpen();
  const address = await addressFor(req.user._id, req.body.addressId);
  const { totalPrice, pointsRedeemed, coupon, deal } = await quoteItems(req.body.items, {
    user: req.user,
    usePoints: req.body.usePoints === true,
    address,
    strict: true,
    coupon: req.body.coupon || undefined,
    dealItem: req.body.dealItem || undefined,
  });
  const rp = await razorpay.orders.create({
    amount: toPaise(totalPrice),
    currency: "INR",
    receipt: `rcpt_${Date.now()}`,
    notes: { userId: req.user._id.toString(), points: String(pointsRedeemed || 0), coupon: coupon?.applied ? coupon.code : "", dealItem: deal?.item || "" },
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
  if (existing) {
    if (existing.user.toString() !== req.user._id.toString()) fail(400, "This payment belongs to another account");
    return res.json({ success: true, order: await loadOrder(existing._id) });
  }

  const rp = await razorpay.orders.fetch(orderId);
  if (rp.notes?.userId !== req.user._id.toString()) fail(400, "This payment belongs to another account");
  const points = Number(rp.notes?.points) || 0;
  const couponCode = rp.notes?.coupon ? normalizeCoupon(rp.notes.coupon) : undefined;
  const dealItem = rp.notes?.dealItem || undefined;

  // Ask Razorpay about the payment itself: it must belong to this order, be
  // captured (or authorized) and not refunded. An order's amount_paid stays the
  // same after a refund, so it alone can't tell.
  const payment = await razorpay.payments.fetch(paymentId);
  if (payment.order_id !== orderId) fail(400, "This payment doesn't match the order");
  if (!["captured", "authorized"].includes(payment.status) || Number(payment.amount_refunded) > 0) {
    fail(400, "This payment was refunded or didn't go through");
  }

  // Only one verify call may act on a payment, ever.
  try {
    await PaymentClaim.create({ rzpOrderId: orderId, user: req.user._id });
  } catch (err) {
    if (err.code !== 11000) throw err;
    const claim = await PaymentClaim.findOne({ rzpOrderId: orderId });
    if (claim?.order) return res.json({ success: true, order: await loadOrder(claim.order) });
    if (claim?.state === "refunded") fail(400, "This payment was already refunded because the order couldn't be placed. Please order again");
    fail(409, "This payment is already being confirmed. Please wait a moment and check My orders");
  }

  try {
    const address = await addressFor(req.user._id, req.body.addressId);
    const { totalPrice } = await quoteItems(req.body.items, { user: req.user, usePoints: points, address, strict: true, coupon: couponCode, dealItem });
    if (Number(payment.amount) < toPaise(totalPrice)) fail(409, "Prices changed while you were paying");
    const order = await createOrder({
      user: req.user,
      items: req.body.items,
      addressId: req.body.addressId,
      note: req.body.note,
      paymentMethod: "online",
      paymentInfo: { orderId, paymentId, signature, status: "Paid" },
      usePoints: points,
      coupon: couponCode,
      dealItem,
    });
    await PaymentClaim.updateOne({ rzpOrderId: orderId }, { state: "placed", order: order._id });
    res.status(201).json({ success: true, order });
  } catch (err) {
    // The customer has paid but no order was made: give the money back. The claim
    // stays, marked refunded, so this payment can't be used again.
    const saved = await Order.exists({ "paymentInfo.orderId": orderId }).catch(() => true);
    if (!saved) await PaymentClaim.updateOne({ rzpOrderId: orderId }, { state: "refunded", note: err.message }).catch(() => {});
    if (!saved && Number(payment.amount) > 0) {
      try {
        await razorpay.payments.refund(paymentId, { amount: Number(payment.amount), notes: { reason: "order not placed" } });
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
