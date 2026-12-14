const mongoose = require("mongoose");
const bcrypt = require("bcryptjs");

const userSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, unique: true, required: true, lowercase: true, trim: true },
    number: { type: Number, unique: true, required: true },
    password: { type: String, required: true, select: false },
    role: { type: String, enum: ["user", "admin", "delivery"], default: "user", index: true },
    isActive: { type: Boolean, default: true },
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
    createdAt: this.createdAt,
  };
};

module.exports = mongoose.model("User", userSchema);
