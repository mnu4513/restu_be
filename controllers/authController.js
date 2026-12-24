const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const bcrypt = require("bcryptjs");
const User = require("../models/User");
const { handle, fail } = require("../utils/http");
const { sendEmail, emailEnabled } = require("../utils/email");
const loyalty = require("../services/loyalty");
const { otpEmail } = require("../utils/emailTemplates");
const { APP_NAME, PHONE } = require("../config/constants");
const phones = require("../services/phone");
const accounts = require("../services/accounts");
const dues = require("../services/dues");

const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_RESEND_MS = 45 * 1000;
const otps = new Map(); // `${purpose}:${email}` -> { hash, expires, attempts, sentAt }

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const NAME_RE = /^[a-zA-Z][a-zA-Z .'-]{1,39}$/;
const PHONE_RE = /^[6-9]\d{9}$/;

const normEmail = (e) => String(e || "").trim().toLowerCase();
const hashOtp = (otp) => crypto.createHash("sha256").update(String(otp)).digest("hex");
const signSession = (user) => jwt.sign({ id: user._id, v: user.tokenVersion || 0 }, process.env.JWT_SECRET, { expiresIn: "30d" });
const session = (user) => ({ success: true, user: user.toPublic(), token: signSession(user) });

const checkName = (name) => {
  if (!name || !NAME_RE.test(String(name).trim())) fail(400, "Please enter your name (letters only, 2–40 characters)");
  return String(name).trim();
};
const checkPhone = (number) => {
  const digits = String(number || "").replace(/\D/g, "").slice(-10);
  if (!PHONE_RE.test(digits)) fail(400, "Please enter a valid 10-digit mobile number");
  return Number(digits);
};
const checkPassword = (password) => {
  if (typeof password !== "string" || password.length < 8) fail(400, "Password must be at least 8 characters");
  if (password.length > 72) fail(400, "Password must be at most 72 characters");
  return password;
};

// Prunes expired codes so the map can't grow forever.
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of otps) if (v.expires < now) otps.delete(k);
}, 60 * 1000).unref();

async function issueOtp(purpose, email, name) {
  const key = `${purpose}:${email}`;
  const prev = otps.get(key);
  if (prev && Date.now() - prev.sentAt < OTP_RESEND_MS) {
    const wait = Math.ceil((OTP_RESEND_MS - (Date.now() - prev.sentAt)) / 1000);
    fail(429, `Please wait ${wait}s before asking for another code`);
  }
  const otp = String(crypto.randomInt(100000, 1000000));
  otps.set(key, { hash: hashOtp(otp), expires: Date.now() + OTP_TTL_MS, attempts: 0, sentAt: Date.now() });

  const sent = await sendEmail({
    to: email,
    subject: purpose === "reset" ? `Reset your ${APP_NAME} password` : `Your ${APP_NAME} verification code`,
    html: otpEmail(name || "there", otp),
  });

  // For local testing only: with OTP_DEV_ECHO=true (and email off, outside
  // production) the code is shown in the server log and the response. Anything
  // less explicit would let anyone reset any password if email ever stopped working.
  const devMode = process.env.OTP_DEV_ECHO === "true" && !emailEnabled && process.env.NODE_ENV !== "production";
  if (devMode) console.log(`🔐 OTP for ${email} (${purpose}): ${otp}`);
  if (!sent && !devMode) {
    otps.delete(key);
    fail(502, "We couldn't send the email. Please try again in a minute");
  }
  return devMode ? { devOtp: otp } : {};
}

function consumeOtp(purpose, email, otp) {
  const key = `${purpose}:${email}`;
  const rec = otps.get(key);
  if (!rec || rec.expires < Date.now()) {
    otps.delete(key);
    fail(400, "That code has expired. Please request a new one");
  }
  rec.attempts += 1;
  if (rec.attempts > 5) {
    otps.delete(key);
    fail(429, "Too many wrong attempts. Please request a new code");
  }
  if (rec.hash !== hashOtp(String(otp || "").trim())) fail(400, "That code isn't right");
  otps.delete(key);
}

// POST /api/auth/send-otp { name, email }
exports.sendOtp = handle(async (req, res) => {
  const name = checkName(req.body.name);
  const email = normEmail(req.body.email);
  if (!EMAIL_RE.test(email)) fail(400, "Please enter a valid email address");
  if (await User.exists({ email })) fail(409, "An account with this email already exists. Try signing in");
  const extra = await issueOtp("verify", email, name);
  res.json({ success: true, message: `We've sent a 6-digit code to ${email}`, ...extra });
});

// POST /api/auth/verify-otp { email, otp } -> short-lived proof used by /register
exports.verifyOtp = handle(async (req, res) => {
  const email = normEmail(req.body.email);
  consumeOtp("verify", email, req.body.otp);
  const verificationToken = jwt.sign({ email, purpose: "verify" }, process.env.JWT_SECRET, { expiresIn: "30m" });
  res.json({ success: true, message: "Email verified", verificationToken });
});

// POST /api/auth/register { name, email, number, password, verificationToken }
exports.register = handle(async (req, res) => {
  const name = checkName(req.body.name);
  const email = normEmail(req.body.email);
  const number = checkPhone(req.body.number);
  const password = checkPassword(req.body.password);

  let proof;
  try {
    proof = jwt.verify(req.body.verificationToken || "", process.env.JWT_SECRET);
  } catch {
    fail(400, "Please verify your email first");
  }
  if (proof.purpose !== "verify" || proof.email !== email) fail(400, "Please verify your email first");

  if (await User.exists({ email })) fail(409, "An account with this email already exists");
  await phones.checkAvailable(number);

  // A COD block on an earlier account with this number carries over.
  const cod = await phones.inheritedCodBlock(number);
  const user = await User.create({ name, email, number, password, ...(cod ? { cod } : {}) });
  await phones.record(number, user._id);
  // Back after deleting an account: anything owed comes along, and there's no second welcome bonus.
  const before = await phones.deletedAccounts(number);
  if (before.length) await dues.moveTo(user._id, before);
  const bonus = before.length ? null : await loyalty.grantWelcome(user).catch((err) => {
    console.error("Welcome bonus failed:", err.message);
    return null;
  });
  res.status(201).json({ ...session(user), welcomeBonus: bonus ? { points: bonus.points, expiresAt: bonus.expiresAt } : null });
});

// POST /api/auth/login { email, password } - "email" may also be the phone number
exports.login = handle(async (req, res) => {
  const id = String(req.body.email || "").trim();
  const { password } = req.body;
  if (!id || !password) fail(400, "Please enter your email or phone and password");

  const digits = id.replace(/\D/g, "");
  const query = id.includes("@")
    ? { email: { $in: [id, id.toLowerCase()] } }
    : { number: Number(digits.slice(-10)) || -1 };
  const user = await User.findOne(query).select("+password");

  if (!user || !(await user.checkPassword(String(password)))) fail(401, "Incorrect email/phone or password");
  if (user.isActive === false) fail(403, "This account has been disabled. Please contact us");

  if (user.needsRehash()) {
    // Setting the same string wouldn't count as a change, so hash it here.
    user.password = await bcrypt.hash(String(password), 10);
    await user.save();
  }
  res.json(session(user));
});

// POST /api/auth/forgot-password { email }
exports.forgotPassword = handle(async (req, res) => {
  const email = normEmail(req.body.email);
  if (!EMAIL_RE.test(email)) fail(400, "Please enter a valid email address");
  const user = await User.findOne({ email });
  // Same answer whether or not the account exists, so emails can't be probed.
  const extra = user ? await issueOtp("reset", email, user.name) : {};
  res.json({ success: true, message: "If that email has an account, we've sent it a reset code", ...extra });
});

// POST /api/auth/reset-password { email, otp, password }
exports.resetPassword = handle(async (req, res) => {
  const email = normEmail(req.body.email);
  const password = checkPassword(req.body.password);
  consumeOtp("reset", email, req.body.otp);
  const user = await User.findOne({ email });
  if (!user) fail(400, "That code isn't right");
  user.password = password;
  user.tokenVersion = (user.tokenVersion || 0) + 1; // signs out every other session
  await user.save();
  res.json(session(user));
});

// GET /api/auth/profile
exports.getProfile = handle(async (req, res) => {
  res.json({ success: true, user: req.user.toPublic() });
});

// PUT /api/auth/profile { name, number }
exports.updateProfile = handle(async (req, res) => {
  const { user } = req;
  if (req.body.name !== undefined) user.name = checkName(req.body.name);
  let changed = null;
  if (req.body.number !== undefined) {
    const number = checkPhone(req.body.number);
    if (number !== user.number) {
      const wait = user.numberChangedAt && user.numberChangedAt.getTime() + PHONE.changeEveryDays * 86400000 - Date.now();
      if (wait > 0) fail(429, `You can change your mobile number once every ${PHONE.changeEveryDays} days. Try again after ${new Date(Date.now() + wait).toLocaleDateString("en-IN", { day: "numeric", month: "short" })}`);
      await phones.checkAvailable(number, user._id);
      changed = { from: user.number, to: number };
      user.number = number;
      user.numberChangedAt = new Date();
    }
  }
  await user.save();
  if (changed) {
    // Both numbers stay counted against this account for a year.
    await phones.record(changed.from, user._id);
    await phones.record(changed.to, user._id);
  }
  res.json({ success: true, user: user.toPublic() });
});

// POST /api/auth/delete-account { password } - deletes the account in ACCOUNT_DELETE_DAYS days
exports.deleteAccount = handle(async (req, res) => {
  const user = await User.findById(req.user._id).select("+password");
  if (!(await user.checkPassword(String(req.body.password || "")))) fail(400, "That password is incorrect");
  res.json({ success: true, user: (await accounts.scheduleDeletion(user)).toPublic() });
});

// POST /api/auth/keep-account - the customer changed their mind
exports.keepAccount = handle(async (req, res) => {
  res.json({ success: true, user: (await accounts.keep(req.user)).toPublic() });
});

// PUT /api/auth/password { currentPassword, newPassword }
exports.changePassword = handle(async (req, res) => {
  const user = await User.findById(req.user._id).select("+password");
  if (!(await user.checkPassword(String(req.body.currentPassword || "")))) fail(400, "Your current password is incorrect");
  user.password = checkPassword(req.body.newPassword);
  user.tokenVersion = (user.tokenVersion || 0) + 1; // signs out every other session
  await user.save();
  // This device gets a fresh token so it stays signed in.
  res.json({ success: true, message: "Password updated", token: signSession(user) });
});
