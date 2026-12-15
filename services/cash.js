// Cash-on-delivery money a rider has collected but not yet handed to the restaurant.
const mongoose = require("mongoose");
const Order = require("../models/Order");

const toId = (id) => (id instanceof mongoose.Types.ObjectId ? id : new mongoose.Types.ObjectId(String(id)));

// Delivered orders paid in cash whose money is still with the rider. UPI payments
// went to the restaurant, so they are never owed. `cashHandover: null` also matches
// orders delivered before handovers were tracked.
const withRider = (rider) => ({
  paymentMethod: "cod",
  deliveryStatus: "Delivered",
  deliveryPerson: rider ? toId(rider) : { $ne: null },
  cashCollectedVia: { $ne: "upi" },
  cashHandover: null,
});

// Delivered orders paid by UPI that nobody has confirmed yet: paid to the
// restaurant's own UPI ID (or recorded before UPI checks existed). Razorpay QR
// payments and ones an admin marked are already verified.
const upiToCheck = (rider) => ({
  paymentMethod: "cod",
  deliveryStatus: "Delivered",
  deliveryPerson: rider ? toId(rider) : { $ne: null },
  cashCollectedVia: "upi",
  "upiPayment.status": { $ne: "verified" },
});

// Reads the payment choice from a request; anything unclear counts as cash, so
// money is never silently left off a rider's balance.
const collectedVia = (value) => (value === "upi" ? "upi" : "cash");

// Cash orders a rider has picked up and is about to collect for.
const onTheWay = (rider) => ({
  paymentMethod: "cod",
  deliveryStatus: { $in: ["Picked Up", "Out for Delivery"] },
  status: { $ne: "Cancelled" },
  deliveryPerson: rider ? toId(rider) : { $ne: null },
});

// { [riderId]: { amount, orders, oldestAt } }
async function heldByRider(rider) {
  const rows = await Order.aggregate([
    { $match: withRider(rider) },
    { $group: { _id: "$deliveryPerson", amount: { $sum: "$totalPrice" }, orders: { $sum: 1 }, oldestAt: { $min: "$deliveryDeliveredAt" } } },
  ]);
  return new Map(rows.map((r) => [r._id.toString(), { amount: Math.round(r.amount * 100) / 100, orders: r.orders, oldestAt: r.oldestAt }]));
}

module.exports = { withRider, onTheWay, heldByRider, upiToCheck, toId, collectedVia };
