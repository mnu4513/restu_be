const Order = require("../models/Order");
const { emitRiderLocation } = require("../socket");
const { fail } = require("../utils/http");

// Where a rider is, shared with the customers whose orders they're carrying,
// only while an order is picked up or on the way.
const SHARING = ["Picked Up", "Out for Delivery"];
const MIN_GAP_MS = 4000;
const last = new Map(); // riderId -> time of the last accepted update

const num = (v, min, max) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= min && n <= max ? n : undefined;
};

// -> { sharing, orders } (sharing false tells the app it can stop sending)
async function update(rider, body) {
  const lat = num(body?.lat, -90, 90);
  const lng = num(body?.lng, -180, 180);
  if (lat === undefined || lng === undefined) fail(400, "A location needs lat and lng");
  const orders = await Order.find({ deliveryPerson: rider._id, deliveryStatus: { $in: SHARING }, status: { $nin: ["Cancelled", "Delivered"] } })
    .select("_id user")
    .lean();
  if (!orders.length) return { sharing: false, orders: 0 };

  const key = String(rider._id);
  const now = Date.now();
  if (now - (last.get(key) || 0) < MIN_GAP_MS) return { sharing: true, orders: orders.length, skipped: true };
  last.set(key, now);

  const location = {
    lat: Math.round(lat * 1e6) / 1e6,
    lng: Math.round(lng * 1e6) / 1e6,
    accuracy: num(body.accuracy, 0, 100000),
    heading: num(body.heading, 0, 360),
    at: new Date(now),
  };
  await Order.updateMany({ _id: { $in: orders.map((o) => o._id) } }, { $set: { riderLocation: location } });
  for (const o of orders) emitRiderLocation(o, location);
  return { sharing: true, orders: orders.length };
}

module.exports = { update, SHARING };
