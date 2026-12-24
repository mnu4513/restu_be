const Order = require("../models/Order");
const costs = require("../services/costs");
const { handle, fail } = require("../utils/http");

// Sales for a range of India-time days. A sale is a delivered online order or a
// counter bill that wasn't cancelled; cancelled and open orders are counted apart.
const TZ = "+05:30";
const OFFSET_MS = 330 * 60000;
const DAY_MS = 86400000;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

function range(q) {
  const today = new Date(Date.now() + OFFSET_MS).toISOString().slice(0, 10);
  const from = DAY.test(q.from || "") ? q.from : today;
  const to = DAY.test(q.to || "") ? q.to : from;
  const start = new Date(`${from}T00:00:00.000Z`).getTime() - OFFSET_MS;
  const end = new Date(`${to}T00:00:00.000Z`).getTime() - OFFSET_MS + DAY_MS;
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) fail(400, "Choose a valid date range");
  if (end - start > 366 * DAY_MS) fail(400, "Choose at most a year");
  return { from, to, start: new Date(start), end: new Date(end) };
}

const COUNTED = {
  $or: [
    { $and: [{ $eq: ["$channel", "counter"] }, { $ne: ["$status", "Cancelled"] }] },
    { $and: [{ $ne: ["$channel", "counter"] }, { $eq: ["$status", "Delivered"] }] },
  ],
};
const isCounter = { $eq: ["$channel", "counter"] };
const sumIf = (cond, value = "$totalPrice") => ({ $sum: { $cond: [cond, value, 0] } });
const r2 = (n) => Math.round((n || 0) * 100) / 100;

// GET /api/admin/reports/sales?from=YYYY-MM-DD&to=YYYY-MM-DD
exports.sales = handle(async (req, res) => {
  const { from, to, start, end } = range(req.query);
  const [facets] = await Order.aggregate([
    { $match: { createdAt: { $gte: start, $lt: end } } },
    {
      $addFields: {
        counted: COUNTED,
        day: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt", timezone: TZ } },
        hour: { $hour: { date: "$createdAt", timezone: TZ } },
        payKey: {
          $cond: [
            isCounter,
            { $concat: ["counter_", { $ifNull: ["$counter.paidVia", "cash"] }] },
            { $cond: [{ $eq: ["$paymentMethod", "cod"] }, { $cond: [{ $eq: ["$cashCollectedVia", "upi"] }, "cod_upi", "cod_cash"] }, "online"] },
          ],
        },
      },
    },
    {
      $facet: {
        totals: [
          { $match: { counted: true } },
          {
            $group: {
              _id: null,
              orders: { $sum: 1 },
              revenue: { $sum: "$totalPrice" },
              onlineOrders: sumIf({ $not: [isCounter] }, 1),
              onlineRevenue: sumIf({ $not: [isCounter] }),
              counterOrders: sumIf(isCounter, 1),
              counterRevenue: sumIf(isCounter),
              itemsTotal: { $sum: "$subtotal" },
              deliveryFees: { $sum: "$deliveryFee" },
              couponDiscount: { $sum: "$couponDiscount" },
              prepaidDiscount: { $sum: "$prepaidDiscount" },
              cashback: { $sum: "$cashback" },
              pointsRedeemed: { $sum: "$pointsRedeemed" },
              duesCollected: { $sum: "$duesCollected" },
              tax: { $sum: "$tax" },
            },
          },
        ],
        online: [
          { $match: { channel: { $ne: "counter" } } },
          { $group: { _id: "$status", orders: { $sum: 1 }, value: { $sum: "$totalPrice" }, refunded: { $sum: { $ifNull: ["$paymentInfo.refundedAmount", 0] } }, wasteCharged: { $sum: "$wasteCharge" } } },
        ],
        counterCancelled: [
          { $match: { channel: "counter", status: "Cancelled" } },
          { $group: { _id: null, bills: { $sum: 1 }, value: { $sum: "$totalPrice" } } },
        ],
        daily: [
          { $match: { counted: true } },
          { $group: { _id: "$day", online: sumIf({ $not: [isCounter] }), counter: sumIf(isCounter), orders: { $sum: 1 } } },
          { $sort: { _id: 1 } },
        ],
        hourly: [{ $match: { counted: true } }, { $group: { _id: "$hour", orders: { $sum: 1 }, revenue: { $sum: "$totalPrice" } } }],
        payments: [{ $match: { counted: true } }, { $group: { _id: "$payKey", orders: { $sum: 1 }, amount: { $sum: "$totalPrice" } } }],
        rupeeItems: [
          { $match: { counted: true, "items.deal": true } },
          { $unwind: "$items" },
          { $match: { "items.deal": true } },
          { $group: { _id: null, given: { $sum: "$items.quantity" }, saved: { $sum: { $subtract: ["$items.worth", "$items.unitPrice"] } } } },
        ],
        // Best sellers, without the ₹1 items (counted above).
        items: [
          { $match: { counted: true } },
          { $unwind: "$items" },
          { $match: { "items.deal": { $ne: true } } },
          {
            $group: {
              _id: { $ifNull: ["$items.menuItem", "$items.name"] },
              name: { $last: "$items.name" },
              category: { $last: "$items.category" },
              quantity: { $sum: "$items.quantity" },
              revenue: { $sum: { $multiply: ["$items.unitPrice", "$items.quantity"] } },
              online: sumIf({ $not: [isCounter] }, "$items.quantity"),
              counter: sumIf(isCounter, "$items.quantity"),
            },
          },
          { $sort: { revenue: -1 } },
          { $limit: 25 },
        ],
        coupons: [
          { $match: { counted: true, "coupon.code": { $type: "string" } } },
          { $group: { _id: "$coupon.code", orders: { $sum: 1 }, discount: { $sum: "$couponDiscount" }, revenue: { $sum: "$totalPrice" } } },
          { $sort: { orders: -1 } },
        ],
      },
    },
  ]);

  const t = facets.totals[0] || {};
  const byStatus = Object.fromEntries(facets.online.map((s) => [s._id, s]));
  const cancelled = byStatus.Cancelled || {};
  const open = facets.online.filter((s) => !["Delivered", "Cancelled"].includes(s._id));

  // Every day in the range, with zeros for days without sales.
  const dayMap = new Map(facets.daily.map((d) => [d._id, d]));
  const days = [];
  for (let t0 = new Date(`${from}T00:00:00.000Z`).getTime(); t0 <= new Date(`${to}T00:00:00.000Z`).getTime(); t0 += DAY_MS) {
    const key = new Date(t0).toISOString().slice(0, 10);
    const d = dayMap.get(key) || {};
    days.push({ day: key, online: r2(d.online), counter: r2(d.counter), orders: d.orders || 0 });
  }
  const hourMap = new Map(facets.hourly.map((h) => [h._id, h]));

  res.json({
    success: true,
    from,
    to,
    totals: {
      orders: t.orders || 0,
      revenue: r2(t.revenue),
      average: t.orders ? r2(t.revenue / t.orders) : 0,
      online: { orders: t.onlineOrders || 0, revenue: r2(t.onlineRevenue) },
      counter: { orders: t.counterOrders || 0, revenue: r2(t.counterRevenue) },
      itemsTotal: r2(t.itemsTotal),
      deliveryFees: r2(t.deliveryFees),
      discounts: { coupon: r2(t.couponDiscount), payOnline: r2(t.prepaidDiscount), points: r2(t.pointsRedeemed) },
      // Given for ₹1 instead of the usual price. Already in itemsTotal at ₹1, so not a discount off it.
      rupeeItems: { given: facets.rupeeItems[0]?.given || 0, saved: r2(facets.rupeeItems[0]?.saved) },
      // Given as points on orders from when cashback was offered; it shows as a discount when it's spent.
      cashback: r2(t.cashback),
      duesCollected: r2(t.duesCollected),
      tax: r2(t.tax),
    },
    cancelled: {
      online: { orders: cancelled.orders || 0, value: r2(cancelled.value), refunded: r2(cancelled.refunded), wasteCharged: r2(cancelled.wasteCharged) },
      counter: { bills: facets.counterCancelled[0]?.bills || 0, value: r2(facets.counterCancelled[0]?.value) },
    },
    open: { orders: open.reduce((s, o) => s + o.orders, 0), value: r2(open.reduce((s, o) => s + o.value, 0)) },
    days,
    hours: Array.from({ length: 24 }, (_, h) => ({ hour: h, orders: hourMap.get(h)?.orders || 0, revenue: r2(hourMap.get(h)?.revenue) })),
    payments: Object.fromEntries(facets.payments.map((p) => [p._id, { orders: p.orders, amount: r2(p.amount) }])),
    items: facets.items.map((i) => ({ name: i.name, category: i.category, quantity: i.quantity, revenue: r2(i.revenue), online: i.online, counter: i.counter })),
    coupons: facets.coupons.map((c) => ({ code: c._id, orders: c.orders, discount: r2(c.discount), revenue: r2(c.revenue) })),
  });
});

// How many days, weeks or months the profit report goes back, this one included.
const PERIODS = { day: 7, week: 8, month: 6 };

// The first day of each period, oldest first, and of the one after the last. Weeks start on Monday.
function periodStarts(by) {
  const today = new Date(Date.now() + OFFSET_MS);
  const [y, m, d] = [today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()];
  const monday = d - ((today.getUTCDay() + 6) % 7);
  const start = { day: (i) => Date.UTC(y, m, d + i), week: (i) => Date.UTC(y, m, monday + 7 * i), month: (i) => Date.UTC(y, m + i, 1) }[by];
  return Array.from({ length: PERIODS[by] + 1 }, (_, i) => start(i + 1 - PERIODS[by]));
}

// GET /api/admin/reports/profit?by=day|week|month
// Sales, cost and profit per period and by how customers paid, for the same sales as
// the sales report. `sales` is the money received: what customers paid with points or
// cashback isn't in it, though the cost of those items is. Items sold before their
// cost was entered use the cost they have now; `missing` counts those that have none.
exports.profit = handle(async (req, res) => {
  const by = Object.hasOwn(PERIODS, String(req.query.by)) ? req.query.by : "day";
  const starts = periodStarts(by);
  const [orders, current] = await Promise.all([
    Order.find({
      createdAt: { $gte: new Date(starts[0] - OFFSET_MS) },
      $or: [{ channel: "counter", status: { $ne: "Cancelled" } }, { channel: { $ne: "counter" }, status: "Delivered" }],
    })
      .select("createdAt channel paymentMethod totalPrice pointsRedeemed items.menuItem items.name items.quantity items.size costs")
      .lean(),
    costs.byProduct(),
  ]);

  const blank = () => ({ orders: 0, sales: 0, cost: 0, known: 0, missing: 0 });
  const periods = starts.slice(0, -1).map((from, i) => ({
    from,
    to: starts[i + 1] - DAY_MS,
    points: 0,
    withoutCost: new Set(),
    ways: { prepaid: blank(), cod: blank(), counter: blank() },
  }));
  for (const o of orders) {
    const at = new Date(o.createdAt).getTime() + OFFSET_MS;
    const period = periods.findLast((p) => p.from <= at);
    const way = period.ways[o.channel === "counter" ? "counter" : o.paymentMethod === "cod" ? "cod" : "prepaid"];
    way.orders += 1;
    way.sales += o.totalPrice || 0;
    period.points += o.pointsRedeemed || 0;
    (o.items || []).forEach((line, i) => {
      const quantity = line.quantity || 1;
      const cost = o.costs?.[i] ?? costs.unitCost(current.get(String(line.menuItem)), line);
      if (cost === null) {
        way.missing += quantity;
        period.withoutCost.add(line.name || "Item");
      } else {
        way.known += quantity;
        way.cost += cost * quantity;
      }
    });
  }

  const close = (w) => ({ ...w, sales: r2(w.sales), cost: r2(w.cost), profit: r2(w.sales - w.cost) });
  const isoDay = (t) => new Date(t).toISOString().slice(0, 10);
  res.json({
    success: true,
    by,
    periods: periods.map(({ from, to, points, withoutCost, ways }) => {
      const total = blank();
      for (const w of Object.values(ways)) for (const k of Object.keys(total)) total[k] += w[k];
      return {
        from: isoDay(from),
        to: isoDay(to),
        total: close(total),
        ways: Object.fromEntries(Object.entries(ways).map(([k, w]) => [k, close(w)])),
        points: r2(points),
        withoutCost: [...withoutCost].slice(0, 20),
      };
    }),
  });
});

const csvCell = (v) => {
  const s = v === null || v === undefined ? "" : String(v);
  // Quote, and keep spreadsheet apps from running a cell as a formula.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) || safe !== s ? `"${safe.replace(/"/g, '""')}"` : safe;
};

// GET /api/admin/reports/orders.csv?from=&to= - one row per order, every status
exports.ordersCsv = handle(async (req, res) => {
  const { from, to, start, end } = range(req.query);
  const orders = await Order.find({ createdAt: { $gte: start, $lt: end } })
    .sort({ createdAt: 1 })
    .limit(20000)
    .populate("user", "name number")
    .populate("counter.billedBy", "name")
    .lean();
  const head = ["Date", "Time", "Order", "Channel", "Status", "Customer", "Phone", "Items", "Items total", "Coupon", "Coupon discount", "Pay-online discount", "Points used", "Delivery fee", "Dues collected", "Total", "Payment", "Payment status", "Refunded", "Billed by"];
  const rows = orders.map((o) => {
    const local = new Date(new Date(o.createdAt).getTime() + OFFSET_MS).toISOString();
    const counter = o.channel === "counter";
    const payment = counter ? `Counter ${o.counter?.paidVia || "cash"}` : o.paymentMethod === "cod" ? `Cash on delivery${o.cashCollectedVia === "upi" ? " (UPI)" : ""}` : "Online";
    return [
      local.slice(0, 10),
      local.slice(11, 16),
      String(o._id).slice(-6).toUpperCase(),
      counter ? "Counter" : "Online",
      o.status,
      o.user?.name || "",
      o.user?.number || o.counter?.phone || "",
      (o.items || []).reduce((s, i) => s + i.quantity, 0),
      o.subtotal,
      o.coupon?.code || "",
      o.couponDiscount || 0,
      o.prepaidDiscount || 0,
      o.pointsRedeemed || 0,
      o.deliveryFee || 0,
      o.duesCollected || 0,
      o.totalPrice,
      payment,
      counter ? "Paid" : o.paymentInfo?.status || "",
      o.paymentInfo?.refundedAmount || 0,
      o.counter?.billedBy?.name || "",
    ];
  });
  const csv = [head, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n");
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="restu-orders-${from}-to-${to}.csv"`);
  res.send(`\uFEFF${csv}`);
});
