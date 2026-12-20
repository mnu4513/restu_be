const mongoose = require("mongoose");

// One row per Razorpay order that /api/payment/verify has started on. It makes
// verify single-use: a payment that was refunded (because its order could not be
// placed) can never be replayed into an order, and two verify calls at once
// can't both act on the same payment.
const paymentClaimSchema = new mongoose.Schema(
  {
    rzpOrderId: { type: String, required: true, unique: true },
    user: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    // processing: a verify call is working on it; placed: the order exists;
    // refunded: the order failed and the money went back, so it is spent.
    state: { type: String, enum: ["processing", "placed", "refunded"], default: "processing" },
    order: { type: mongoose.Schema.Types.ObjectId, ref: "Order" },
    note: String,
  },
  { timestamps: true }
);

module.exports = mongoose.model("PaymentClaim", paymentClaimSchema);
