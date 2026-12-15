// Cash-on-delivery orders paid by UPI at the door.
//
// The rider shows a single-use Razorpay UPI QR for the exact order total (plus a
// payment link the customer can open instead). Razorpay tells us when it is paid,
// so the payment is verified without trusting the rider. Payments made straight to
// the restaurant's own UPI ID can't be checked this way: the rider records the UPI
// reference and an admin matches it against the bank statement.
const { razorpay, toPaise } = require("./payments");
const { fail } = require("../utils/http");

const LIFETIME_MS = 30 * 60 * 1000;
const UPI_REF = /^\d{12}$/;

const shortId = (id) => String(id).slice(-6).toUpperCase();
const seconds = (date) => Math.floor(date.getTime() / 1000);
const reason = (err) => err?.error?.description || err?.message || "Razorpay error";

const isVerified = (order) => order.upiPayment?.status === "verified";

// A QR or link is reused until it is about to expire or the total changed.
const stillUsable = (req, amount) =>
  !!(req?.qrId || req?.linkId) && req.amount === amount && req.expiresAt && req.expiresAt.getTime() - Date.now() > 2 * 60 * 1000;

const plain = (req) =>
  req?.qrId || req?.linkId
    ? { qrImage: req.qrImage || null, linkUrl: req.linkUrl || null, amount: req.amount, expiresAt: req.expiresAt }
    : null;

// Stops an unpaid QR and link from taking money later. Never throws.
async function closeRequest(req) {
  if (!razorpay || !req) return;
  await Promise.allSettled([
    req.qrId && razorpay.qrCode.close(req.qrId),
    req.linkId && razorpay.paymentLink.cancel(req.linkId),
  ]);
}

// Creates, or reuses, the QR and link for an order. Saves the order.
async function requestUpi(order) {
  if (!razorpay) fail(503, "UPI collection isn't set up. Take cash, or ask the customer to pay the restaurant's UPI");
  const amount = order.totalPrice;
  if (stillUsable(order.upiRequest, amount)) return plain(order.upiRequest);

  await closeRequest(order.upiRequest);
  const expiresAt = new Date(Date.now() + LIFETIME_MS);
  const description = `Order #${shortId(order._id)}`;
  const notes = { order: order._id.toString(), purpose: "cod-upi" };
  const [qr, link] = await Promise.allSettled([
    razorpay.qrCode.create({
      type: "upi_qr",
      name: (process.env.APP_NAME || "Restu").slice(0, 40),
      usage: "single_use",
      fixed_amount: true,
      payment_amount: toPaise(amount),
      description,
      close_by: seconds(expiresAt),
      notes,
    }),
    razorpay.paymentLink.create({
      amount: toPaise(amount),
      currency: "INR",
      accept_partial: false,
      description,
      reference_id: `${order._id}-${Date.now().toString(36)}`,
      expire_by: seconds(expiresAt),
      notify: { sms: false, email: false },
      reminder_enable: false,
      notes,
    }),
  ]);
  if (qr.status === "rejected" && link.status === "rejected") {
    console.error(`UPI request failed for ${order._id}:`, reason(qr.reason), "/", reason(link.reason));
    fail(502, `Couldn't create the UPI QR: ${reason(qr.reason)}`);
  }
  order.upiRequest = {
    qrId: qr.value?.id,
    qrImage: qr.value?.image_url,
    linkId: link.value?.id,
    linkUrl: link.value?.short_url,
    amount,
    expiresAt,
  };
  order.markModified("upiRequest");
  await order.save();
  return plain(order.upiRequest);
}

// A captured payment for at least the order total, from the QR or the link.
async function findPayments(order) {
  const req = order.upiRequest;
  const due = toPaise(req.amount ?? order.totalPrice);
  const found = [];
  const [qr, link] = await Promise.allSettled([
    req.qrId ? razorpay.qrCode.fetchAllPayments(req.qrId) : null,
    req.linkId ? razorpay.paymentLink.fetch(req.linkId) : null,
  ]);
  for (const p of qr.value?.items || []) {
    if (["captured", "authorized"].includes(p.status) && p.amount >= due) found.push({ id: p.id, amount: p.amount, status: p.status });
  }
  if (link.value?.status === "paid") {
    for (const p of link.value.payments || []) {
      if (p.status === "captured" && p.amount >= due && !found.some((f) => f.id === p.payment_id)) {
        found.push({ id: p.payment_id, amount: p.amount, status: p.status });
      }
    }
  }
  return found;
}

// Asks Razorpay whether the customer has paid. Marks the order verified (the caller
// saves it) and returns true when they have.
async function checkUpi(order) {
  if (isVerified(order)) return true;
  if (!razorpay || !(order.upiRequest?.qrId || order.upiRequest?.linkId)) return false;

  let payments;
  try {
    payments = await findPayments(order);
  } catch (err) {
    console.error(`UPI check failed for ${order._id}:`, reason(err));
    return false;
  }
  if (!payments.length) return false;

  const [paid, ...extra] = payments;
  if (paid.status === "authorized") {
    await razorpay.payments.capture(paid.id, paid.amount, "INR").catch((err) => console.error(`Capture failed for ${paid.id}:`, reason(err)));
  }
  order.upiPayment = { via: "razorpay", status: "verified", reference: paid.id, paidAt: new Date() };
  order.set("paymentInfo.paymentId", paid.id);
  order.set("paymentInfo.status", "Paid");
  order.history.push({ status: order.status, by: "system", note: `Customer paid ₹${paid.amount / 100} by UPI, confirmed by Razorpay (${paid.id})` });

  // Paid twice (QR and link): give the second payment back.
  for (const p of extra) {
    try {
      await razorpay.payments.refund(p.id, { amount: p.amount, notes: { reason: "paid twice", order: order._id.toString() } });
      order.history.push({ status: order.status, by: "system", note: `Second UPI payment ${p.id} refunded automatically` });
    } catch (err) {
      order.history.push({ status: order.status, by: "system", note: `Customer paid twice. Refund ${p.id} from the Razorpay dashboard (${reason(err)})` });
    }
  }
  await closeRequest(order.upiRequest);
  return true;
}

// Validates a UPI reference (UTR) typed by a rider and checks it isn't used already.
async function directReference(Order, order, value) {
  const ref = String(value || "").replace(/\s+/g, "");
  if (!UPI_REF.test(ref)) fail(400, "Enter the 12-digit UPI reference (UTR) from the customer's payment screen");
  const other = await Order.findOne({ "upiPayment.reference": ref, _id: { $ne: order._id } }).select("_id");
  if (other) fail(409, `That UPI reference is already recorded on order #${shortId(other._id)}`);
  return ref;
}

module.exports = { requestUpi, checkUpi, closeRequest, directReference, isVerified, plain, UPI_REF };
