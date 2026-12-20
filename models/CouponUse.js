const mongoose = require("mongoose");

// One use of a coupon by one order. `n` numbers a customer's uses of a coupon
// (1, 2, …): the unique index stops two checkouts at once from both taking the
// customer's last allowed use. Removed again if the order is cancelled.
const couponUseSchema = new mongoose.Schema(
  {
    coupon: { type: mongoose.Schema.Types.ObjectId, ref: "Coupon", required: true },
    user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    order: { type: mongoose.Schema.Types.ObjectId, ref: "Order", required: true, unique: true },
    n: { type: Number, required: true },
    discount: { type: Number, default: 0 },
  },
  { timestamps: true }
);

couponUseSchema.index({ coupon: 1, user: 1, n: 1 }, { unique: true });

module.exports = mongoose.model("CouponUse", couponUseSchema);
