const Razorpay = require("razorpay");

const razorpay =
  process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET
    ? new Razorpay({ key_id: process.env.RAZORPAY_KEY_ID, key_secret: process.env.RAZORPAY_KEY_SECRET })
    : null;

const toPaise = (rupees) => Math.round(rupees * 100);

// Online orders, and cash-on-delivery orders the customer paid with the rider's
// Razorpay UPI QR (their payment id is on the order too).
const wasPaidOnline = (order) =>
  (order.paymentMethod !== "cod" || order.upiPayment?.via === "razorpay") &&
  order.paymentInfo?.status === "Paid" &&
  !!order.paymentInfo?.paymentId;

// Refunds a cancelled online order in full and records the result on the
// order (the caller saves it). Never throws: a refund problem must not stop the
// cancellation, so a failure is recorded as "Refund failed" for the admin.
async function refundIfPaid(order, by) {
  if (!wasPaidOnline(order)) return null;
  const info = order.paymentInfo;
  let note;
  try {
    if (!razorpay) throw new Error("Razorpay keys are not configured");
    const refund = await razorpay.payments.refund(info.paymentId, {
      amount: toPaise(order.totalPrice),
      notes: { order: order._id.toString(), cancelledBy: by },
    });
    info.status = "Refunded";
    info.refundId = refund.id;
    info.refundedAt = new Date();
    note = `Refunded ₹${order.totalPrice} to the original payment method`;
  } catch (err) {
    const reason =
      err?.error?.description || err?.message || (err?.statusCode === 404 ? "payment not found in Razorpay" : `Razorpay error ${err?.statusCode || ""}`.trim());
    if (/fully refunded|already been refunded/i.test(reason)) {
      info.status = "Refunded";
      info.refundedAt = info.refundedAt || new Date();
      note = "Payment had already been refunded";
    } else {
      info.status = "Refund failed";
      note = `Automatic refund failed: ${reason}. Refund it from the Razorpay dashboard.`;
      console.error(`💸 Refund failed for order ${order._id}:`, reason);
    }
  }
  order.markModified("paymentInfo");
  order.history.push({ status: order.status, by: "system", note });
  return info.status;
}

module.exports = { razorpay, toPaise, refundIfPaid };
