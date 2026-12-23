const mongoose = require("mongoose");
const User = require("../models/User");
const Order = require("../models/Order");
const { handle, fail, isObjectId } = require("../utils/http");
const { COUNTER } = require("../config/constants");
const { quoteItems } = require("../services/orderService");
const loyalty = require("../services/loyalty");
const costs = require("../services/costs");
const Points = require("../models/Points");

// In-store sales. A bill is saved as an order with channel "counter": already
// paid and handed over, so it is created Delivered and never goes to a rider.
// Staff see and cancel only their own bills; admins see everyone's.

const round2 = (n) => Math.round(n * 100) / 100;
const isAdmin = (user) => user.role === "admin";
const by = (user) => (isAdmin(user) ? "admin" : "staff");

const POPULATE = [
  { path: "user", select: "name number" },
  { path: "counter.billedBy", select: "name role" },
  { path: "counter.cancelledBy", select: "name role" },
];

const digitsOf = (phone) => String(phone || "").replace(/\D/g, "").replace(/^(91|0)(?=\d{10}$)/, "");

// A customer account by its 10-digit phone number, or null.
async function customerByPhone(phone) {
  const digits = digitsOf(phone);
  if (!/^\d{10}$/.test(digits)) return null;
  const user = await User.findOne({ number: Number(digits), role: "user" });
  return user && user.isActive !== false ? user : null;
}

// The start and end of a day in India time, from "YYYY-MM-DD" (default today).
function dayRange(date) {
  const day = /^\d{4}-\d{2}-\d{2}$/.test(String(date || "")) ? date : new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  const start = new Date(`${day}T00:00:00+05:30`);
  return { day, start, end: new Date(start.getTime() + 86400000) };
}

const cancelDeadline = (order) => new Date(order.createdAt.getTime() + COUNTER.cancelMinutes * 60000);

// GET /api/counter/customer?phone= -> { customer: { _id, name, points } | null }
exports.findCustomer = handle(async (req, res) => {
  const user = await customerByPhone(req.query.phone);
  if (!user) return res.json({ success: true, customer: null });
  res.json({ success: true, customer: { _id: user._id, name: user.name, points: await loyalty.balance(user._id) } });
});

// POST /api/counter/quote { items, phone? } -> the bill's prices and the points it would earn
exports.quote = handle(async (req, res) => {
  const customer = await customerByPhone(req.body.phone);
  const { pointsToEarn, ...quote } = await quoteItems(req.body.items, { counter: true });
  res.json({ success: true, ...quote, pointsToEarn: customer ? pointsToEarn : 0 });
});

// POST /api/counter/bills { items, paidVia, cashGiven?, reference?, phone?, note? }
exports.createBill = handle(async (req, res) => {
  const paidVia = String(req.body.paidVia || "");
  if (!COUNTER.paidVia.includes(paidVia)) fail(400, "Choose how the customer paid");
  const { pointsToEarn, ...quote } = await quoteItems(req.body.items, { counter: true });

  let cashGiven;
  if (paidVia === "cash" && req.body.cashGiven !== undefined && req.body.cashGiven !== "" && req.body.cashGiven !== null) {
    cashGiven = round2(Number(req.body.cashGiven));
    if (!Number.isFinite(cashGiven) || cashGiven < quote.totalPrice) fail(400, "The cash given is less than the total");
    if (cashGiven > quote.totalPrice + 100000) fail(400, "Check the cash amount");
  }
  const phone = digitsOf(req.body.phone);
  if (req.body.phone && !/^\d{10}$/.test(phone)) fail(400, "A phone number has 10 digits");
  const customer = phone ? await customerByPhone(phone) : null;
  const label = { cash: "cash", upi: "UPI", card: "card" }[paidVia];

  const order = await Order.create({
    _id: new mongoose.Types.ObjectId(),
    user: customer?._id,
    channel: "counter",
    ...quote,
    costs: await costs.forLines(quote.items),
    pointsEarned: customer ? pointsToEarn : 0,
    note: String(req.body.note || "").slice(0, 300),
    status: "Delivered",
    paymentMethod: "counter",
    paymentInfo: { status: "Paid" },
    counter: {
      billedBy: req.user._id,
      paidVia,
      cashGiven,
      reference: paidVia !== "cash" ? String(req.body.reference || "").trim().slice(0, 40) || undefined : undefined,
      phone: phone || undefined,
    },
    history: [{ status: "Sold at the counter", by: by(req.user), note: `Billed by ${req.user.name} · paid by ${label}` }],
  });
  if (customer) await loyalty.creditForOrder(order);
  res.status(201).json({ success: true, bill: await Order.findById(order._id).populate(POPULATE) });
});

// GET /api/counter/bills?date=YYYY-MM-DD&staff=<id>
// -> that day's bills (staff: their own) and the totals a shift hands over.
exports.getBills = handle(async (req, res) => {
  const { day, start, end } = dayRange(req.query.date);
  const filter = { channel: "counter", createdAt: { $gte: start, $lt: end } };
  if (!isAdmin(req.user)) filter["counter.billedBy"] = req.user._id;
  else if (isObjectId(String(req.query.staff || ""))) filter["counter.billedBy"] = req.query.staff;

  const bills = await Order.find(filter).populate(POPULATE).sort({ createdAt: -1 }).limit(1000);

  const blank = () => ({ bills: 0, total: 0, cash: 0, upi: 0, card: 0 });
  const totals = { ...blank(), cancelled: { bills: 0, total: 0 }, pointsGiven: 0 };
  const people = new Map();
  for (const b of bills) {
    if (b.status === "Cancelled") {
      totals.cancelled.bills += 1;
      totals.cancelled.total = round2(totals.cancelled.total + b.totalPrice);
      continue;
    }
    const who = b.counter?.billedBy;
    const key = who?._id?.toString() || "unknown";
    if (!people.has(key)) people.set(key, { _id: who?._id || null, name: who?.name || "Unknown", ...blank() });
    for (const t of [totals, people.get(key)]) {
      t.bills += 1;
      t.total = round2(t.total + b.totalPrice);
      t[b.counter.paidVia] = round2(t[b.counter.paidVia] + b.totalPrice);
    }
    totals.pointsGiven += b.pointsEarned || 0;
  }

  res.json({
    success: true,
    day,
    bills,
    totals,
    // Admins: who took what, so each person's cash can be checked at the end of a shift.
    people: isAdmin(req.user) ? [...people.values()].sort((a, b) => b.total - a.total) : undefined,
    cancelMinutes: COUNTER.cancelMinutes,
  });
});

// PUT /api/counter/bills/:id/cancel { reason? }
// Staff: their own bill, within COUNTER.cancelMinutes. Admins: any bill, any time.
exports.cancelBill = handle(async (req, res) => {
  if (!isObjectId(req.params.id)) fail(404, "Bill not found");
  const order = await Order.findOne({ _id: req.params.id, channel: "counter" });
  if (!order) fail(404, "Bill not found");
  if (order.status === "Cancelled") fail(400, "This bill is already cancelled");
  if (!isAdmin(req.user)) {
    if (order.counter?.billedBy?.toString() !== req.user._id.toString()) fail(403, "Only an admin can cancel another person's bill");
    if (Date.now() > cancelDeadline(order).getTime()) fail(403, `Bills can only be cancelled within ${COUNTER.cancelMinutes} minutes. Ask an admin`);
    // Otherwise points could be credited, spent online, then the bill cancelled.
    const lot = await Points.findOne({ order: order._id, kind: "earn" }).lean();
    if (lot && lot.remaining < lot.points) fail(403, "The customer has already used points from this bill. Ask an admin to cancel it");
  }

  const reason = String(req.body.reason || "").trim().slice(0, 120);
  const claimed = await Order.findOneAndUpdate(
    { _id: order._id, status: { $ne: "Cancelled" } },
    {
      $set: { status: "Cancelled", "counter.cancelledBy": req.user._id, "paymentInfo.status": "Refunded" },
      $push: { history: { status: "Cancelled", by: by(req.user), note: `Cancelled by ${req.user.name}${reason ? `: ${reason}` : ""}` } },
    },
    { returnDocument: "after" }
  );
  if (!claimed) fail(400, "This bill is already cancelled");
  const taken = await loyalty.revokeForOrder(claimed, req.user._id);
  res.json({ success: true, bill: await Order.findById(order._id).populate(POPULATE), pointsTakenBack: taken });
});
