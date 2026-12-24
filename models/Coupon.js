const mongoose = require("mongoose");

// A code customers type at checkout. Admin-managed. One coupon per order, and never
// together with the pay-online offer or the ₹1 item (services/rupeeDeal.js).
const couponSchema = new mongoose.Schema(
  {
    code: { type: String, required: true, unique: true, uppercase: true, trim: true, match: [/^[A-Z0-9]{3,20}$/, "A code is 3 to 20 letters or digits"] },
    description: { type: String, trim: true, maxlength: 120, default: "" },
    type: { type: String, enum: ["percent", "flat"], required: true },
    // percent: 1–90 (% of the items total); flat: rupees off.
    value: { type: Number, required: true, min: 1 },
    // percent only: the most it can take off, in rupees (none = no cap).
    maxDiscount: { type: Number, min: 1 },
    // Items total needed to use it.
    minOrder: { type: Number, default: 0, min: 0 },
    startsAt: Date,
    expiresAt: Date,
    // Uses across all customers (none = unlimited), and per customer.
    usageLimit: { type: Number, min: 1 },
    perUser: { type: Number, default: 1, min: 1, max: 100 },
    firstOrderOnly: { type: Boolean, default: false },
    onlineOnly: { type: Boolean, default: false },
    active: { type: Boolean, default: true },
    usedCount: { type: Number, default: 0 },
    discountGiven: { type: Number, default: 0 },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
  },
  { timestamps: true }
);

couponSchema.pre("validate", function () {
  if (this.type === "percent" && this.value > 90) this.invalidate("value", "A percentage can be at most 90");
  if (this.type === "flat") this.maxDiscount = undefined;
  if (this.startsAt && this.expiresAt && this.expiresAt <= this.startsAt) this.invalidate("expiresAt", "The end date must be after the start date");
});

module.exports = mongoose.model("Coupon", couponSchema);
