const mongoose = require("mongoose");

// Money a customer owes for food wasted through their fault on a cash-on-delivery
// order (refused at the door, or cancelled after the kitchen started). It is
// added to their next order; an admin can waive it.
const dueSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
    order: { type: mongoose.Schema.Types.ObjectId, ref: "Order", required: true, unique: true }, // the wasted order
    amount: { type: Number, required: true, min: 0 },
    reason: String,
    status: { type: String, enum: ["open", "paid", "waived"], default: "open" },
    paidOrder: { type: mongoose.Schema.Types.ObjectId, ref: "Order", default: null }, // the order that collected it
    by: { type: mongoose.Schema.Types.ObjectId, ref: "User" }, // who charged or waived it
  },
  { timestamps: true }
);

dueSchema.index({ user: 1, status: 1 });

module.exports = mongoose.model("Due", dueSchema);
