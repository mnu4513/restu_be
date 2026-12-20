const Coupon = require("../models/Coupon");
const CouponUse = require("../models/CouponUse");
const { handle, fail, isObjectId } = require("../utils/http");
const { normalize } = require("../services/coupons");

const num = (v) => (v === "" || v === null || v === undefined ? undefined : Number(v));
const date = (v) => {
  if (v === "" || v === null || v === undefined) return undefined;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) fail(400, "That date isn't valid");
  return d;
};

// The fields an admin can set, from the request body.
function pick(body) {
  const out = {};
  if (body.code !== undefined) out.code = normalize(body.code);
  if (body.description !== undefined) out.description = String(body.description || "").trim().slice(0, 120);
  if (body.type !== undefined) out.type = body.type;
  for (const f of ["value", "maxDiscount", "minOrder", "usageLimit", "perUser"]) if (body[f] !== undefined) out[f] = num(body[f]);
  for (const f of ["startsAt", "expiresAt"]) if (body[f] !== undefined) out[f] = date(body[f]);
  for (const f of ["firstOrderOnly", "onlineOnly", "active"]) if (body[f] !== undefined) out[f] = body[f] === true;
  return out;
}

const view = (c) => ({ ...c.toObject(), status: !c.active ? "off" : c.expiresAt && c.expiresAt <= new Date() ? "expired" : c.usageLimit && c.usedCount >= c.usageLimit ? "used up" : c.startsAt && c.startsAt > new Date() ? "scheduled" : "live" });

// GET /api/admin/coupons
exports.list = handle(async (_req, res) => {
  const coupons = await Coupon.find().sort({ active: -1, createdAt: -1 }).limit(300);
  res.json({ success: true, coupons: coupons.map(view) });
});

// POST /api/admin/coupons
exports.create = handle(async (req, res) => {
  const fields = pick(req.body || {});
  if (await Coupon.exists({ code: fields.code })) fail(409, `${fields.code} already exists`);
  const coupon = await Coupon.create({ ...fields, createdBy: req.user._id });
  res.status(201).json({ success: true, coupon: view(coupon) });
});

// PUT /api/admin/coupons/:id - the code can't change once it has been used
exports.update = handle(async (req, res) => {
  if (!isObjectId(req.params.id)) fail(404, "Coupon not found");
  const coupon = await Coupon.findById(req.params.id);
  if (!coupon) fail(404, "Coupon not found");
  const fields = pick(req.body || {});
  if (fields.code && fields.code !== coupon.code) {
    if (coupon.usedCount > 0) fail(400, "A code that has been used can't be renamed. Make a new one instead");
    if (await Coupon.exists({ code: fields.code })) fail(409, `${fields.code} already exists`);
  }
  // Clearing an optional limit.
  for (const f of ["maxDiscount", "usageLimit", "startsAt", "expiresAt"]) if (f in fields && fields[f] === undefined) coupon[f] = undefined;
  Object.assign(coupon, Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)));
  await coupon.save();
  res.json({ success: true, coupon: view(coupon) });
});

// DELETE /api/admin/coupons/:id - only one nobody has used; otherwise turn it off
exports.remove = handle(async (req, res) => {
  if (!isObjectId(req.params.id)) fail(404, "Coupon not found");
  if (await CouponUse.exists({ coupon: req.params.id })) fail(400, "This code has been used. Turn it off instead, so past orders keep their record");
  const gone = await Coupon.findByIdAndDelete(req.params.id);
  if (!gone) fail(404, "Coupon not found");
  res.json({ success: true });
});
