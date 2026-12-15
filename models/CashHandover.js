const mongoose = require("mongoose");

// One record each time a rider hands cash-on-delivery money to the restaurant.
// The orders it covers point back here through Order.cashHandover.
const cashHandoverSchema = new mongoose.Schema(
  {
    rider: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
    amount: { type: Number, required: true },
    orders: [{ type: mongoose.Schema.Types.ObjectId, ref: "Order" }],
    receivedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    note: { type: String, trim: true, maxlength: 200, default: "" },
  },
  { timestamps: true }
);

cashHandoverSchema.index({ createdAt: -1 });

module.exports = mongoose.model("CashHandover", cashHandoverSchema);
