const mongoose = require("mongoose");

// A customer's stars (1–5) for one dish in one delivered order. No text, to keep
// storage small. The dish keeps a running sum and count (Menu.rating).
const ratingSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    order: { type: mongoose.Schema.Types.ObjectId, ref: "Order", required: true },
    menuItem: { type: mongoose.Schema.Types.ObjectId, ref: "Menu", required: true, index: true },
    stars: { type: Number, required: true, min: 1, max: 5 },
  },
  { timestamps: true }
);

ratingSchema.index({ order: 1, menuItem: 1 }, { unique: true });

module.exports = mongoose.model("Rating", ratingSchema);
