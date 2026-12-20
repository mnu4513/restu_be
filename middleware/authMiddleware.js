const jwt = require("jsonwebtoken");
const User = require("../models/User");
const { handle, fail } = require("../utils/http");

const readToken = (req) => {
  const header = req.headers.authorization || "";
  return header.startsWith("Bearer ") ? header.slice(7) : null;
};

const userFromToken = async (token) => {
  try {
    const { id, v, purpose } = jwt.verify(token, process.env.JWT_SECRET);
    if (purpose) return null; // e.g. an email-verification proof isn't a session
    const user = await User.findById(id);
    return user && (v || 0) === (user.tokenVersion || 0) ? user : null;
  } catch {
    return null;
  }
};

exports.userFromToken = userFromToken;

exports.protect = handle(async (req, _res, next) => {
  const token = readToken(req);
  if (!token) fail(401, "Please sign in to continue");
  const user = await userFromToken(token);
  if (!user) fail(401, "Your session has expired. Please sign in again");
  if (user.isActive === false) fail(403, "This account has been disabled");
  req.user = user;
  next();
});

// Like protect, but lets signed-out visitors through (req.user stays unset).
exports.optionalAuth = handle(async (req, _res, next) => {
  const token = readToken(req);
  const user = token ? await userFromToken(token) : null;
  if (user && user.isActive !== false) req.user = user;
  next();
});

const requireRole = (...roles) => (req, _res, next) => {
  if (!req.user || !roles.includes(req.user.role)) {
    return next(Object.assign(new Error("You don't have access to this"), { status: 403 }));
  }
  next();
};

exports.requireRole = requireRole;
exports.admin = requireRole("admin");
// Admins and store staff: products, barcodes, counter billing, viewing orders.
exports.team = requireRole("admin", "staff");
exports.delivery = requireRole("delivery");
exports.customer = requireRole("user");
