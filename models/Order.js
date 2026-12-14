const mongoose = require("mongoose");
const { ORDER_STATUSES, DELIVERY_STATUSES, PAYMENT_METHODS } = require("../config/constants");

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
  },
  { _id: false }
);

const historySchema = new mongoose.Schema(
  {
    status: String,
    note: String,
    by: { type: String, enum: ["customer", "admin", "delivery", "system"], default: "system" },
    at: { type: Date, default: Date.now },
  },
  { _id: false }
);

const orderSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: "User", index: true },
    items: [orderItemSchema],

    subtotal: Number,
    deliveryFee: { type: Number, default: 0 },
    tax: { type: Number, default: 0 },
    // Loyalty points spent on this order (1 point = ₹1), already taken off totalPrice.
    pointsRedeemed: { type: Number, default: 0 },
    // Points this order earns; credited when it is delivered.
    pointsEarned: { type: Number, default: 0 },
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
      status: String, // Paid | Pending | Refunded | Refund failed
      refundId: String,
      refundedAt: Date,
    },
  },
  { timestamps: true }
);

orderSchema.index({ createdAt: -1 });
// A Razorpay order can create one of our orders, never two.
orderSchema.index(
  { "paymentInfo.orderId": 1 },
  { unique: true, partialFilterExpression: { "paymentInfo.orderId": { $type: "string" } } }
);

module.exports = mongoose.model("Order", orderSchema);
