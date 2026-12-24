const mongoose = require("mongoose");
const { ORDER_STATUSES, DELIVERY_STATUSES, PAYMENT_METHODS, COLLECTED_VIA, COUNTER, FAILED_DELIVERY_REASONS } = require("../config/constants");

// Each item keeps a copy of its name, price and picture at the time of the order,
// so past orders and invoices stay correct after the menu changes.
const orderItemSchema = new mongoose.Schema(
  {
    menuItem: { type: mongoose.Schema.Types.ObjectId, ref: "Menu" },
    name: String,
    thumbnail: String,
    category: String,
    unitPrice: Number,
    quantity: { type: Number, default: 1, min: 1 },
    // What the customer picked (food with sizes or options), with the ids so the
    // order can be added to the bag again. `variant` reads "Full · Extra cheese".
    size: { id: mongoose.Schema.Types.ObjectId, name: String },
    choices: [{ _id: false, id: mongoose.Schema.Types.ObjectId, group: String, name: String, price: Number }],
    variant: String,
    // The ₹1 item (services/rupeeDeal.js); `worth` is its usual price.
    deal: Boolean,
    worth: Number,
  },
  { _id: false }
);

const historySchema = new mongoose.Schema(
  {
    status: String,
    note: String,
    by: { type: String, enum: ["customer", "admin", "staff", "delivery", "system"], default: "system" },
    at: { type: Date, default: Date.now },
  },
  { _id: false }
);

const orderSchema = new mongoose.Schema(
  {
    // Counter sales have a user only when the customer gave a phone number that
    // matches their account (so they earn points).
    user: { type: mongoose.Schema.Types.ObjectId, ref: "User", index: true },
    // "counter": sold in the store, already paid and handed over. Orders from before
    // this field have none and are online orders, so query with { $ne: "counter" }.
    channel: { type: String, enum: ["online", "counter"], default: "online" },
    counter: {
      billedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
      paidVia: { type: String, enum: COUNTER.paidVia },
      cashGiven: Number, // cash: what the customer handed over, for the change
      reference: String, // upi / card: optional transaction reference
      phone: String, // as typed, even when it matched no account
      cancelledBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    },
    items: [orderItemSchema],
    // What one unit of each line in `items` cost us when it was sold, in the same order
    // (null: not entered yet). Admins only: services/costs.js.
    costs: { type: [Number], default: undefined, select: false },

    subtotal: Number,
    deliveryFee: { type: Number, default: 0 },
    // Road distance from the store when the order was placed ("estimate" if routing failed).
    deliveryDistance: { km: Number, source: String },
    tax: { type: Number, default: 0 },
    // Loyalty points spent on this order (1 point = ₹1), already taken off totalPrice.
    pointsRedeemed: { type: Number, default: 0 },
    // Points this order earns; credited when it is delivered.
    pointsEarned: { type: Number, default: 0 },
    // Cashback for paying online, in points; credited when it is delivered. Only on
    // orders placed while that was offered.
    cashback: { type: Number, default: 0 },
    // Taken off for paying online (PRICING.prepaidOffer), already off totalPrice.
    prepaidDiscount: { type: Number, default: 0 },
    // A coupon's saving, already off totalPrice. Never together with prepaidDiscount or a ₹1 item.
    couponDiscount: { type: Number, default: 0 },
    coupon: { id: { type: mongoose.Schema.Types.ObjectId, ref: "Coupon" }, code: String },
    // Unpaid charges from earlier wasted orders, added to totalPrice (see models/Due).
    duesCollected: { type: Number, default: 0 },
    totalPrice: Number,
    note: { type: String, trim: true, maxlength: 300, default: "" },

    status: { type: String, enum: ORDER_STATUSES, default: "Pending", index: true },
    history: [historySchema],

    deliveryPerson: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null, index: true },
    deliveryStatus: { type: String, enum: DELIVERY_STATUSES, default: "Unassigned" },
    deliveryAssignedAt: { type: Date, default: null },
    deliveryAcceptedAt: { type: Date, default: null },
    deliveryRejectedAt: { type: Date, default: null },
    deliveryPickedUpAt: { type: Date, default: null },
    deliveryOutAt: { type: Date, default: null },
    deliveryDeliveredAt: { type: Date, default: null },
    // The rider couldn't hand the order over. An admin then cancels it, charging the
    // customer (decision "charged") or not ("waived").
    deliveryFailure: {
      reason: { type: String, enum: Object.keys(FAILED_DELIVERY_REASONS) },
      note: String,
      at: Date,
      decision: { type: String, enum: ["charged", "waived"] },
      decidedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
      decidedAt: Date,
    },
    // The rider's last known position while carrying this order (cleared on delivery).
    riderLocation: { lat: Number, lng: Number, accuracy: Number, heading: Number, at: Date },
    // What the customer was charged for food wasted on this order, if anything.
    wasteCharge: { type: Number, default: 0 },

    deliveryAddress: {
      label: String,
      addressLine: String,
      landmark: String,
      city: String,
      state: String,
      pincode: String,
      location: { lat: Number, lng: Number },
    },

    paymentMethod: { type: String, enum: PAYMENT_METHODS, default: "online" },
    paymentInfo: {
      orderId: { type: String },
      paymentId: String,
      signature: String,
      // "Paid" for online orders; "Pending" for cash on delivery until delivered.
      status: String, // Paid | Pending | Refunded | Partly refunded | Refund failed
      refundId: String,
      refundedAmount: Number,
      refundedAt: Date,
    },

    // Cash on delivery: how the customer paid at the door. Orders delivered before
    // this was recorded have none and count as cash.
    cashCollectedVia: { type: String, enum: COLLECTED_VIA },
    // Set when the rider hands the cash to the restaurant. A delivered order paid
    // in cash with no handover is cash the rider still holds.
    cashHandover: { type: mongoose.Schema.Types.ObjectId, ref: "CashHandover", default: null },
    cashHandedOverAt: { type: Date, default: null },

    // Cash on delivery paid by UPI: how we know the money arrived.
    //  via "razorpay": the customer scanned the rider's Razorpay QR or paid the link;
    //                  Razorpay confirmed it, so it is verified.
    //  via "direct":   paid to the restaurant's own UPI ID. The rider records the
    //                  UPI reference (UTR) and the admin checks it against the bank.
    //  via "admin":    an admin marked it paid by UPI, so it counts as checked.
    // status "pending" means the admin still has to check it; "rejected" means the
    // admin found no such payment, so the order moved to the rider's cash. UPI orders
    // from before this was added have no status and are treated as pending.
    upiPayment: {
      via: { type: String, enum: ["razorpay", "direct", "admin"] },
      status: { type: String, enum: ["verified", "pending", "rejected"] },
      reference: String, // Razorpay payment id, or the customer's UPI reference
      paidAt: Date,
      checkedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
      checkedAt: Date,
    },
    // The Razorpay QR code and payment link a rider shows at the door.
    upiRequest: {
      qrId: String,
      qrImage: String,
      linkId: String,
      linkUrl: String,
      amount: Number,
      expiresAt: Date,
    },
  },
  { timestamps: true }
);

// The rider's position is kept only while they're carrying the order.
orderSchema.pre("save", function () {
  const carrying = ["Picked Up", "Out for Delivery"].includes(this.deliveryStatus) && !["Delivered", "Cancelled"].includes(this.status);
  if (!carrying && this.riderLocation?.at) this.riderLocation = undefined;
});

orderSchema.index({ createdAt: -1 });
orderSchema.index({ channel: 1, createdAt: -1 });
orderSchema.index({ "counter.billedBy": 1, createdAt: -1 });
orderSchema.index({ deliveryPerson: 1, paymentMethod: 1, deliveryStatus: 1, cashHandover: 1 });
// A Razorpay order can create one of our orders, never two.
orderSchema.index(
  { "paymentInfo.orderId": 1 },
  { unique: true, partialFilterExpression: { "paymentInfo.orderId": { $type: "string" } } }
);

// One UPI payment can only settle one order.
orderSchema.index(
  { "upiPayment.reference": 1 },
  { unique: true, partialFilterExpression: { "upiPayment.reference": { $type: "string" } } }
);
orderSchema.index({ cashCollectedVia: 1, "upiPayment.status": 1, deliveryDeliveredAt: -1 });

module.exports = mongoose.model("Order", orderSchema);
