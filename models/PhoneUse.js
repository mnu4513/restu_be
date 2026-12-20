const mongoose = require("mongoose");

// Which accounts have used a phone number, and when last, so a number can only
// belong to a few accounts a year (see PHONE in config/constants.js).
const phoneUseSchema = new mongoose.Schema(
  {
    number: { type: Number, required: true },
    user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    at: { type: Date, default: Date.now },
  },
  { timestamps: false }
);

phoneUseSchema.index({ number: 1, user: 1 }, { unique: true });

module.exports = mongoose.model("PhoneUse", phoneUseSchema);
