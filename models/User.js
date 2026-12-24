const mongoose = require("mongoose");
const bcrypt = require("bcryptjs");
const { ROLES } = require("../config/constants");

const userSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, unique: true, required: true, lowercase: true, trim: true },
    number: { type: Number, unique: true, required: true },
    password: { type: String, required: true, select: false },
    // staff: adds products and bills at the counter; sees online orders but can't change them.
    role: { type: String, enum: ROLES, default: "user", index: true },
    isActive: { type: Boolean, default: true },
    // Part of every session token; raising it signs the user out everywhere
    // (password change or reset, account disabled).
    tokenVersion: { type: Number, default: 0 },
    numberChangedAt: Date,
    // Set when a customer asks to delete their account: the day it goes (services/accounts.js).
    deleteAt: { type: Date, index: true, sparse: true },
    // Cash on delivery is turned off after a COD order is wasted through the
    // customer's fault (refused at the door, cancelled after cooking). Only an admin
    // turns it back on. `order` is the order that caused it.
    cod: {
      blocked: { type: Boolean, default: false },
      reason: String,
      order: { type: mongoose.Schema.Types.ObjectId, ref: "Order" },
      at: Date,
    },
  },
  { timestamps: true }
);

const isHashed = (value) => typeof value === "string" && /^\$2[aby]\$\d{2}\$/.test(value);

userSchema.pre("save", async function () {
  if (!this.isModified("password") || isHashed(this.password)) return;
  this.password = await bcrypt.hash(this.password, 10);
});

// Older accounts stored the password as plain text. Those still log in once,
// and the password is hashed right after (see authController.login).
userSchema.methods.checkPassword = async function (candidate) {
  if (!this.password) return false;
  if (isHashed(this.password)) return bcrypt.compare(candidate, this.password);
  return candidate === this.password;
};

userSchema.methods.needsRehash = function () {
  return !isHashed(this.password);
};

userSchema.methods.toPublic = function () {
  return {
    _id: this._id,
    name: this.name,
    email: this.email,
    number: this.number,
    role: this.role,
    isActive: this.isActive,
    codBlocked: !!this.cod?.blocked,
    deleteAt: this.deleteAt || null,
    createdAt: this.createdAt,
  };
};

module.exports = mongoose.model("User", userSchema);
