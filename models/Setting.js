const mongoose = require("mongoose");

// Store-wide settings the admin changes from the dashboard, one document per key.
const settingSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true },
    value: { type: mongoose.Schema.Types.Mixed },
  },
  { timestamps: true }
);

module.exports = mongoose.model("Setting", settingSchema);
