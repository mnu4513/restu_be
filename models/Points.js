const mongoose = require("mongoose");

// One row per change to a customer's loyalty points (1 point = ₹1).
// Credits (welcome, earn, cashback, milestone, restore, adjust > 0) carry `remaining` and `expiresAt`
// and are spent oldest-expiry first; debits (redeem, adjust < 0) record which
// credits they used, so a cancelled order can give the points back.
const pointsSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
    kind: { type: String, enum: ["welcome", "earn", "redeem", "restore", "adjust", "milestone", "cashback"], required: true },
    // milestone: which one (1 = the first 10 orders, 2 = 20, ...).
    milestone: Number,
    points: { type: Number, required: true }, // positive for credits, negative for debits
    remaining: { type: Number, default: 0 },
    expiresAt: Date,
    order: { type: mongoose.Schema.Types.ObjectId, ref: "Order" },
    note: String,
    by: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    consumed: [{ _id: false, lot: { type: mongoose.Schema.Types.ObjectId, ref: "Points" }, points: Number }],
    restored: { type: Boolean, default: false },
  },
  { timestamps: true }
);

pointsSchema.index({ user: 1, expiresAt: 1, remaining: 1 });
// At most one welcome bonus per user and one earn / cashback / redeem / restore per order.
pointsSchema.index({ user: 1, kind: 1 }, { unique: true, partialFilterExpression: { kind: "welcome" } });
pointsSchema.index({ user: 1, milestone: 1 }, { unique: true, partialFilterExpression: { kind: "milestone" } });
pointsSchema.index({ order: 1, kind: 1 }, { unique: true, partialFilterExpression: { order: { $type: "objectId" } } });

module.exports = mongoose.model("Points", pointsSchema);
