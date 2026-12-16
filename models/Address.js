const mongoose = require("mongoose");

const addressSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
    label: { type: String, default: "Home", enum: ["Home", "Work", "Other"] },
    addressLine: { type: String, required: true, trim: true },
    landmark: { type: String, trim: true, default: "" },
    city: { type: String, required: true, trim: true },
    state: { type: String, required: true, trim: true },
    pincode: { type: String, required: true, trim: true, match: /^[1-9][0-9]{5}$/ },
    isDefault: { type: Boolean, default: false },
    location: {
      lat: { type: Number },
      lng: { type: Number },
    },
    // Distance from the store, worked out by services/delivery.js. `key` records the
    // store and pin positions it was measured between, so a move triggers a new lookup.
    distance: {
      km: Number,
      source: { type: String, enum: ["road", "estimate"] },
      key: String,
      at: Date,
    },
    lastUsed: { type: Date, default: Date.now },
  },
  { timestamps: true }
);

module.exports = mongoose.model("Address", addressSchema);
