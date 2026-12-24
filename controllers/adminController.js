const User = require("../models/User");
const Order = require("../models/Order");
const Menu = require("../models/Menu");
const { handle, fail, isObjectId, escapeRegex } = require("../utils/http");
const { ORDER_STATUSES, ORDER_TRANSITIONS, ROLES, FAILED_DELIVERY_REASONS } = require("../config/constants");
const dues = require("../services/dues");
const coupons = require("../services/coupons");
const Due = require("../models/Due");
const { loadOrder, POPULATE, notifyStatusChange } = require("../services/orderService");
const { emitOrderUpdate, emitOrderRemoved, disconnectUser } = require("../socket");
const { refundIfPaid } = require("../services/payments");
const loyalty = require("../services/loyalty");
const { heldByRider, collectedVia, upiToCheck } = require("../services/cash");
const upi = require("../services/upi");

const startOfDay = (d = new Date()) => {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
};

// GET /api/admin/stats
exports.getStats = handle(async (_req, res) => {
  const today = startOfDay();
  const weekAgo = new Date(today.getTime() - 6 * 86400000);
  const monthAgo = new Date(today.getTime() - 29 * 86400000);
  const live = { status: { $ne: "Cancelled" } };
  const online = { channel: { $ne: "counter" } };

  const [todayAgg, counterToday, byStatus, daily, topItems, customers, riders, menuCounts, recent, held, unchecked] = await Promise.all([
    Order.aggregate([
      { $match: { ...live, createdAt: { $gte: today } } },
      { $group: { _id: null, revenue: { $sum: "$totalPrice" }, orders: { $sum: 1 } } },
    ]),
    Order.aggregate([
      { $match: { ...live, channel: "counter", createdAt: { $gte: today } } },
      { $group: { _id: "$counter.paidVia", revenue: { $sum: "$totalPrice" }, bills: { $sum: 1 } } },
    ]),
    Order.aggregate([{ $match: online }, { $group: { _id: "$status", count: { $sum: 1 } } }]),
    Order.aggregate([
      { $match: { ...live, createdAt: { $gte: weekAgo } } },
      {
        $group: {
          _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt", timezone: "Asia/Kolkata" } },
          revenue: { $sum: "$totalPrice" },
          orders: { $sum: 1 },
        },
      },
      { $sort: { _id: 1 } },
    ]),
    Order.aggregate([
      { $match: { ...live, createdAt: { $gte: monthAgo } } },
      { $unwind: "$items" },
      { $match: { "items.deal": { $ne: true } } }, // ₹1 items aren't popular on their own
      { $group: { _id: "$items.menuItem", name: { $first: "$items.name" }, quantity: { $sum: "$items.quantity" } } },
      { $sort: { quantity: -1 } },
      { $limit: 5 },
      { $lookup: { from: "menus", localField: "_id", foreignField: "_id", as: "menu" } },
      {
        $project: {
          quantity: 1,
          name: { $ifNull: ["$name", { $arrayElemAt: ["$menu.name", 0] }] },
          thumbnail: { $arrayElemAt: ["$menu.thumbnail", 0] },
        },
      },
    ]),
    User.countDocuments({ role: "user" }),
    User.countDocuments({ role: "delivery", isActive: { $ne: false } }),
    Menu.aggregate([
      {
        $group: {
          _id: "$category",
          total: { $sum: 1 },
          unavailable: { $sum: { $cond: ["$isAvailable", 0, 1] } },
        },
      },
    ]),
    Order.find(online).populate(POPULATE).sort({ createdAt: -1 }).limit(6),
    heldByRider(),
    Order.aggregate([{ $match: upiToCheck() }, { $group: { _id: null, amount: { $sum: "$totalPrice" }, orders: { $sum: 1 } } }]),
  ]);
  const holding = [...held.values()];

  // Fill in days with no orders so the chart has all 7 days.
  const series = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(weekAgo.getTime() + i * 86400000);
    const key = d.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
    const hit = daily.find((x) => x._id === key);
    series.push({ date: key, revenue: hit?.revenue || 0, orders: hit?.orders || 0 });
  }

  const statusCounts = Object.fromEntries(ORDER_STATUSES.map((s) => [s, 0]));
  byStatus.forEach((s) => (statusCounts[s._id] = s.count));

  res.json({
    success: true,
    // Revenue and orders include counter sales; `counter` breaks those out.
    today: { revenue: todayAgg[0]?.revenue || 0, orders: todayAgg[0]?.orders || 0 },
    counter: {
      revenue: Math.round(counterToday.reduce((s, c) => s + c.revenue, 0) * 100) / 100,
      bills: counterToday.reduce((s, c) => s + c.bills, 0),
      byMethod: Object.fromEntries(counterToday.map((c) => [c._id, Math.round(c.revenue * 100) / 100])),
    },
    statusCounts,
    activeOrders: statusCounts.Pending + statusCounts.Accepted + statusCounts.Preparing + statusCounts["Out for Delivery"],
    series,
    topItems,
    customers,
    riders,
    menu: Object.fromEntries(menuCounts.map((m) => [m._id, { total: m.total, unavailable: m.unavailable }])),
    recent,
    // Cash-on-delivery money riders collected but haven't handed over yet.
    cashWithRiders: {
      amount: Math.round(holding.reduce((s, h) => s + h.amount, 0) * 100) / 100,
      riders: holding.length,
      orders: holding.reduce((s, h) => s + h.orders, 0),
      oldestAt: holding.reduce((m, h) => (!m || (h.oldestAt && h.oldestAt < m) ? h.oldestAt : m), null),
    },
    // Paid to the restaurant's own UPI ID and not yet checked against the bank.
    upiToCheck: { amount: Math.round((unchecked[0]?.amount || 0) * 100) / 100, orders: unchecked[0]?.orders || 0 },
  });
});

// GET /api/admin/users?role=&q=
exports.getUsers = handle(async (req, res) => {
  const filter = {};
  if (req.query.role) filter.role = String(req.query.role);
  if (req.query.q) {
    const rx = new RegExp(escapeRegex(String(req.query.q).trim()), "i");
    const digits = String(req.query.q).replace(/\D/g, "");
    filter.$or = [{ name: rx }, { email: rx }, ...(digits.length >= 4 ? [{ $expr: { $regexMatch: { input: { $toString: "$number" }, regex: digits } } }] : [])];
  }
  const users = await User.find(filter).sort({ createdAt: -1 }).limit(500);
  const counts = await Order.aggregate([
    { $match: { user: { $in: users.map((u) => u._id) } } },
    { $group: { _id: "$user", orders: { $sum: 1 }, spent: { $sum: { $cond: [{ $eq: ["$status", "Cancelled"] }, 0, "$totalPrice"] } } } },
  ]);
  const byId = new Map(counts.map((c) => [c._id.toString(), c]));
  const points = await loyalty.balances(users.map((u) => u._id));
  const owed = await Due.aggregate([
    { $match: { user: { $in: users.map((u) => u._id) }, status: "open" } },
    { $group: { _id: "$user", amount: { $sum: "$amount" } } },
  ]);
  const duesBy = new Map(owed.map((d) => [d._id.toString(), Math.round(d.amount * 100) / 100]));
  res.json({
    success: true,
    users: users.map((u) => {
      const id = u._id.toString();
      return { ...u.toPublic(), orders: byId.get(id)?.orders || 0, spent: byId.get(id)?.spent || 0, points: points.get(id) || 0, dues: duesBy.get(id) || 0, codReason: u.cod?.blocked ? u.cod.reason : undefined };
    }),
  });
});

// GET /api/admin/users/:id/points -> the customer's rewards summary
exports.getUserPoints = handle(async (req, res) => {
  if (!isObjectId(req.params.id) || !(await User.exists({ _id: req.params.id }))) fail(404, "User not found");
  res.json({ success: true, ...(await loyalty.summary(req.params.id)) });
});

// POST /api/admin/users/:id/points { points, note } - positive adds, negative removes
exports.adjustUserPoints = handle(async (req, res) => {
  if (!isObjectId(req.params.id)) fail(404, "User not found");
  const user = await User.findById(req.params.id);
  if (!user) fail(404, "User not found");
  if (user.role !== "user") fail(400, "Only customers collect points");
  const note = String(req.body.note || "").trim().slice(0, 120) || (Number(req.body.points) > 0 ? "Bonus from the restaurant" : "Correction by the restaurant");
  await loyalty.adjust(user._id, req.body.points, note, req.user._id);
  res.json({ success: true, ...(await loyalty.summary(user._id)) });
});

// PUT /api/admin/users/:id { role?, isActive? }
exports.updateUser = handle(async (req, res) => {
  if (!isObjectId(req.params.id)) fail(404, "User not found");
  if (req.params.id === req.user._id.toString()) fail(400, "You can't change your own account here");
  const user = await User.findById(req.params.id);
  if (!user) fail(404, "User not found");
  if (req.body.role !== undefined) {
    if (!ROLES.includes(req.body.role)) fail(400, "Unknown role");
    user.role = req.body.role;
    if (user.role !== "user") user.deleteAt = undefined; // only customer accounts delete themselves
  }
  if (req.body.isActive !== undefined) user.isActive = Boolean(req.body.isActive);
  const accessChanged = user.isModified("role") || user.isModified("isActive");
  // Disabling signs them out everywhere, including tokens already handed out.
  if (user.isModified("isActive") && !user.isActive) user.tokenVersion = (user.tokenVersion || 0) + 1;
  await user.save();
  if (accessChanged) disconnectUser(user._id);
  res.json({ success: true, user: user.toPublic() });
});

// GET /api/admin/orders?page=&limit=&status=&q=
exports.getOrders = handle(async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 20));
  // Counter sales have their own page (/api/counter/bills).
  const query = { channel: { $ne: "counter" } };

  const status = String(req.query.status || "");
  if (status === "active") query.status = { $in: ["Pending", "Accepted", "Preparing", "Out for Delivery"] };
  else if (ORDER_STATUSES.includes(status)) query.status = status;

  const q = String(req.query.q || req.query.search || "").trim();
  if (q) {
    if (isObjectId(q)) {
      query.$or = [{ _id: q }, { user: q }, { deliveryPerson: q }];
    } else {
      const rx = new RegExp(escapeRegex(q), "i");
      const users = await User.find({ $or: [{ name: rx }, { email: rx }] }).select("_id");
      const idTail = /^[0-9a-f]{4,23}$/i.test(q)
        ? [{ $expr: { $regexMatch: { input: { $toString: "$_id" }, regex: `${q.toLowerCase()}$` } } }]
        : [];
      query.$or = [{ user: { $in: users.map((u) => u._id) } }, ...idTail];
    }
  }

  const [total, orders] = await Promise.all([
    Order.countDocuments(query),
    Order.find(query).populate(POPULATE).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit),
  ]);
  res.json({ success: true, orders, page, pages: Math.max(1, Math.ceil(total / limit)), total });
});

// PUT /api/admin/orders/:id/status { status }
exports.updateStatus = handle(async (req, res) => {
  const { status } = req.body;
  if (!isObjectId(req.params.id)) fail(404, "Order not found");
  const order = await loadOrder(req.params.id);
  if (!order) fail(404, "Order not found");
  if (order.channel === "counter") fail(400, "Counter bills are cancelled from the Counter page");
  if (!(ORDER_TRANSITIONS[order.status] || []).includes(status)) {
    fail(400, `An order that is ${order.status} can't be moved to ${status}`);
  }
  // The customer asked to cancel after the kitchen started: charge the wasted food.
  const customerFault = status === "Cancelled" && req.body.customerFault === true;
  if (customerFault && !["Accepted", "Preparing"].includes(order.status)) fail(400, "Only an order the kitchen has started can be charged");

  order.status = status;
  let note;
  if (status === "Delivered") {
    order.deliveryDeliveredAt = order.deliveryDeliveredAt || new Date();
    if (order.deliveryPerson) order.deliveryStatus = "Delivered";
    if (order.paymentMethod === "cod") {
      order.set("paymentInfo.status", "Paid");
      if (await upi.checkUpi(order)) {
        order.cashCollectedVia = "upi";
        note = "Customer paid by UPI, confirmed by Razorpay";
      } else {
        order.cashCollectedVia = collectedVia(req.body.collectedVia);
        // An admin saying "UPI" has seen the money arrive.
        if (order.cashCollectedVia === "upi") order.upiPayment = { via: "admin", status: "verified", checkedBy: req.user._id, checkedAt: new Date(), paidAt: new Date() };
        note = order.cashCollectedVia === "upi" ? "Customer paid by UPI" : "Customer paid in cash";
        await upi.closeRequest(order.upiRequest);
      }
    }
  }
  // A customer who already paid the rider's QR gets refunded below like an online order.
  if (status === "Cancelled" && order.paymentMethod === "cod") {
    if (!(await upi.checkUpi(order))) await upi.closeRequest(order.upiRequest);
  }
  if (customerFault) {
    const charged = await dues.chargeForWaste(order, {
      reason: "Cancelled after the kitchen started",
      dispatched: ["Picked Up", "Out for Delivery"].includes(order.deliveryStatus),
      by: req.user._id,
    });
    note = `Customer cancelled after the kitchen started; charged ₹${charged} for the food${order.paymentMethod === "cod" ? ", added to their next order. Cash on delivery turned off" : ""}`;
  }
  order.history.push({ status, by: "admin", note });
  if (status === "Cancelled" && !customerFault) await refundIfPaid(order, "admin");
  const rider = order.deliveryPerson?._id;
  await order.save();
  if (status === "Cancelled") {
    await loyalty.restoreForOrder(order);
    await dues.reopen(order._id);
    await coupons.release(order._id);
  }
  if (status === "Delivered") await loyalty.creditForOrder(order);

  const full = await loadOrder(order._id);
  emitOrderUpdate(full);
  if (status === "Cancelled" && rider) emitOrderRemoved(rider, order._id);
  notifyStatusChange(full);
  res.json({ success: true, order: full });
});

// PUT /api/admin/orders/:id/assign-delivery { deliveryPersonId } (null to unassign)
exports.assignDelivery = handle(async (req, res) => {
  if (!isObjectId(req.params.id)) fail(404, "Order not found");
  const order = await Order.findById(req.params.id);
  if (!order) fail(404, "Order not found");
  if (order.channel === "counter") fail(400, "Counter sales aren't delivered");
  if (["Delivered", "Cancelled"].includes(order.status)) fail(400, "This order is already closed");
  if (["Picked Up", "Out for Delivery"].includes(order.deliveryStatus)) {
    fail(400, "The rider already has this order. It can't be reassigned now");
  }
  if (order.deliveryStatus === "Failed") fail(400, "This delivery failed. Close the order first");

  const previous = order.deliveryPerson?.toString();
  const riderId = req.body.deliveryPersonId;

  if (!riderId) {
    order.deliveryPerson = null;
    order.deliveryStatus = "Unassigned";
  } else {
    if (!isObjectId(String(riderId))) fail(400, "Choose a rider");
    const rider = await User.findById(riderId);
    if (!rider || rider.role !== "delivery") fail(400, "That person isn't a delivery rider");
    if (rider.isActive === false) fail(400, "That rider's account is disabled");
    order.deliveryPerson = rider._id;
    order.deliveryStatus = "Assigned";
    order.history.push({ status: "Assigned", by: "admin", note: `Assigned to ${rider.name}` });
  }
  order.deliveryAssignedAt = riderId ? new Date() : null;
  order.deliveryAcceptedAt = order.deliveryRejectedAt = order.deliveryPickedUpAt = order.deliveryOutAt = null;
  await order.save();

  const full = await loadOrder(order._id);
  emitOrderUpdate(full);
  if (previous && previous !== String(riderId || "")) emitOrderRemoved(previous, order._id);
  res.json({ success: true, message: riderId ? "Rider assigned" : "Rider removed", order: full });
});

const ON_THE_ROAD = ["Picked Up", "Out for Delivery"];
const OPEN_STATUSES = ["Pending", "Accepted", "Preparing", "Out for Delivery"];

// GET /api/admin/riders (admin or staff) -> each rider with the open orders they
// hold, plus the open orders no rider has yet.
exports.getRiders = handle(async (_req, res) => {
  const [riders, open] = await Promise.all([
    User.find({ role: "delivery" }).sort({ name: 1 }),
    Order.find({ channel: { $ne: "counter" }, status: { $in: OPEN_STATUSES } }).populate(POPULATE).sort({ createdAt: 1 }),
  ]);
  const byRider = new Map();
  const waiting = [];
  for (const o of open) {
    const id = o.deliveryPerson?._id?.toString();
    if (!id || o.deliveryStatus === "Rejected") waiting.push(o);
    else byRider.set(id, [...(byRider.get(id) || []), o]);
  }
  // Delivered today, by rider, as a sense of each rider's day.
  const today = startOfDay();
  const done = await Order.aggregate([
    { $match: { deliveryPerson: { $ne: null }, status: "Delivered", deliveryDeliveredAt: { $gte: today } } },
    { $group: { _id: "$deliveryPerson", count: { $sum: 1 } } },
  ]);
  const doneBy = new Map(done.map((d) => [d._id.toString(), d.count]));
  const list = riders
    .map((r) => {
      const orders = byRider.get(r._id.toString()) || [];
      const onRoad = orders.filter((o) => ON_THE_ROAD.includes(o.deliveryStatus)).length;
      return {
        _id: r._id,
        name: r.name,
        number: r.number,
        isActive: r.isActive !== false,
        // busy: carrying an order; assigned: has orders but none picked up; free: nothing open
        state: onRoad ? "busy" : orders.length ? "assigned" : "free",
        orders,
        deliveredToday: doneBy.get(r._id.toString()) || 0,
      };
    })
    // Disabled riders only appear while they still hold an order.
    .filter((r) => r.isActive || r.orders.length);
  res.json({ success: true, riders: list, waiting });
});

// PUT /api/admin/orders/:id/failed-delivery { charge, reason?, note? }
// Closes an order the rider couldn't hand over (reported by the rider, or by the
// admin with a reason). charge: true bills the customer for the wasted food (the
// kitchen items and the delivery fee) and, for cash on delivery, turns it off.
exports.failedDelivery = handle(async (req, res) => {
  if (!isObjectId(req.params.id)) fail(404, "Order not found");
  const order = await loadOrder(req.params.id);
  if (!order) fail(404, "Order not found");
  if (order.channel === "counter") fail(400, "Counter sales aren't delivered");
  if (["Delivered", "Cancelled"].includes(order.status)) fail(400, "This order is already closed");
  if (order.deliveryStatus !== "Failed") {
    if (order.status !== "Out for Delivery") fail(400, "Only an order that is out for delivery can be marked as not delivered");
    const reason = String(req.body.reason || "");
    if (!FAILED_DELIVERY_REASONS[reason]) fail(400, "Say why it couldn't be delivered");
    order.deliveryStatus = "Failed";
    order.deliveryFailure = { reason, note: String(req.body.note || "").trim().slice(0, 200), at: new Date() };
  }
  if (order.paymentMethod === "cod") {
    if (await upi.checkUpi(order)) {
      await order.save();
      fail(400, "Razorpay shows the customer paid by UPI for this order, so it can't be marked as not delivered");
    }
    await upi.closeRequest(order.upiRequest);
  }

  const charge = req.body.charge === true;
  const label = FAILED_DELIVERY_REASONS[order.deliveryFailure.reason] || "Not delivered";
  order.status = "Cancelled";
  order.set("deliveryFailure.decision", charge ? "charged" : "waived");
  order.set("deliveryFailure.decidedBy", req.user._id);
  order.set("deliveryFailure.decidedAt", new Date());
  let note = `Not delivered: ${label.toLowerCase()}. No charge`;
  if (charge) {
    const amount = await dues.chargeForWaste(order, { reason: label, dispatched: true, by: req.user._id });
    note = `Not delivered: ${label.toLowerCase()}. Customer charged ₹${amount} for the food and delivery${order.paymentMethod === "cod" ? ", added to their next order. Cash on delivery turned off" : ""}`;
  } else {
    await refundIfPaid(order, "admin");
  }
  order.history.push({ status: "Cancelled", by: "admin", note });
  const rider = order.deliveryPerson?._id;
  await order.save();
  await loyalty.restoreForOrder(order);
  await dues.reopen(order._id);
  await coupons.release(order._id);

  const full = await loadOrder(order._id);
  emitOrderUpdate(full);
  if (rider) emitOrderRemoved(rider, order._id);
  notifyStatusChange(full);
  res.json({ success: true, order: full });
});

// PUT /api/admin/users/:id/cod { allowed: true } - turns cash on delivery back on
exports.allowCod = handle(async (req, res) => {
  if (!isObjectId(req.params.id)) fail(404, "User not found");
  const user = await User.findById(req.params.id);
  if (!user) fail(404, "User not found");
  if (req.body.allowed !== true) fail(400, "Nothing to change");
  user.cod = { blocked: false };
  await user.save();
  res.json({ success: true, user: { ...user.toPublic(), dues: (await dues.openFor(user._id)).amount } });
});

// POST /api/admin/users/:id/dues/waive - cancels everything the customer owes
exports.waiveDues = handle(async (req, res) => {
  if (!isObjectId(req.params.id)) fail(404, "User not found");
  const user = await User.findById(req.params.id);
  if (!user) fail(404, "User not found");
  const { modifiedCount } = await dues.waiveAll(user._id, req.user._id);
  res.json({ success: true, waived: modifiedCount, user: { ...user.toPublic(), dues: 0 } });
});
