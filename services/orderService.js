const Menu = require("../models/Menu");
const Order = require("../models/Order");
const Address = require("../models/Address");
const mongoose = require("mongoose");
const { PRICING } = require("../config/constants");
const loyalty = require("./loyalty");
const { deliveryFor, deliverable } = require("./delivery");
const { fail, isObjectId } = require("../utils/http");
const { emitOrderUpdate } = require("../socket");
const { sendEmailLater } = require("../utils/email");
const templates = require("../utils/emailTemplates");
const { generateInvoiceBuffer } = require("../utils/generateInvoice");

const round2 = (n) => Math.round(n * 100) / 100;

const priceBreakdown = (subtotal, pointsRedeemed = 0, deliveryFee = 0) => {
  const tax = round2((subtotal * PRICING.taxPercent) / 100);
  return {
    subtotal: round2(subtotal),
    deliveryFee,
    tax,
    pointsRedeemed,
    totalPrice: round2(subtotal + deliveryFee + tax - pointsRedeemed),
  };
};

// Checks the cart against the live menu and prices it on the server.
// Accepts [{ menuItem | _id, quantity }]. Repeated items are merged.
// With a customer, `usePoints` spends points: true = as many as allowed,
// a number = exactly that many (fails if no longer available).
// `address` (a saved Address) prices delivery by distance; with `strict` an address
// we can't deliver to fails instead of being reported in `delivery`.
async function quoteItems(rawItems, { user, usePoints, address, strict = false } = {}) {
  if (!Array.isArray(rawItems) || rawItems.length === 0) fail(400, "Your bag is empty");
  if (rawItems.length > 50) fail(400, "Too many different items in one order");

  const quantities = new Map();
  for (const raw of rawItems) {
    const id = String(raw?.menuItem?._id || raw?.menuItem || raw?._id || "");
    const qty = Number(raw?.quantity);
    if (!isObjectId(id)) fail(400, "An item in your bag is invalid");
    if (!Number.isInteger(qty) || qty < 1 || qty > 50) fail(400, "Quantities must be between 1 and 50");
    quantities.set(id, (quantities.get(id) || 0) + qty);
  }

  const products = await Menu.find({ _id: { $in: [...quantities.keys()] } });
  const byId = new Map(products.map((p) => [p._id.toString(), p]));

  let subtotal = 0;
  const items = [];
  for (const [id, quantity] of quantities) {
    const p = byId.get(id);
    if (!p) fail(404, "An item in your bag is no longer on the menu");
    if (!p.isAvailable) fail(409, `${p.name} is sold out right now`);
    const unitPrice = p.finalPrice || round2(p.price * (1 - (p.discount || 0) / 100));
    subtotal += unitPrice * quantity;
    items.push({ menuItem: p._id, name: p.name, thumbnail: p.thumbnail, category: p.category, unitPrice, quantity });
  }

  subtotal = round2(subtotal);
  if (subtotal < PRICING.minOrder) fail(400, `The minimum order is ₹${PRICING.minOrder}`);

  const customer = user && user.role === "user";
  const available = customer ? await loyalty.balance(user._id) : 0;
  const maxRedeemable = loyalty.maxRedeemable(subtotal, available);
  let pointsRedeemed = 0;
  if (customer && usePoints === true) pointsRedeemed = maxRedeemable;
  else if (customer && Number(usePoints) > 0) {
    pointsRedeemed = Math.floor(Number(usePoints));
    if (pointsRedeemed > maxRedeemable) fail(409, "Your points balance changed. Please review your order and try again");
  }

  const delivery = await deliveryFor(subtotal, address);
  if (strict && !address) fail(400, "Please choose a delivery address");
  if (strict && !deliverable(delivery)) fail(400, delivery.message);

  const totals = priceBreakdown(subtotal, pointsRedeemed, delivery.fee);
  return {
    items,
    ...totals,
    delivery,
    pointsToEarn: loyalty.pointsToEarn(items, subtotal, pointsRedeemed),
    points: customer ? { balance: available, maxRedeemable } : null,
  };
}

// The customer's own saved address, or a 400.
async function addressFor(userId, addressId) {
  if (!isObjectId(String(addressId || ""))) fail(400, "Please choose a delivery address");
  const address = await Address.findOne({ _id: addressId, user: userId });
  if (!address) fail(400, "That address could not be found");
  return address;
}

const POPULATE = [
  { path: "user", select: "name email number" },
  { path: "deliveryPerson", select: "name email number" },
  { path: "items.menuItem", select: "name thumbnail price discount finalPrice category unit isVeg isAvailable" },
];

const loadOrder = (id) => Order.findById(id).populate(POPULATE);

async function createOrder({ user, items, addressId, note, paymentMethod, paymentInfo, usePoints }) {
  const address = await addressFor(user._id, addressId);
  const { points, pointsToEarn, delivery, ...quote } = await quoteItems(items, { user, usePoints, address, strict: true });

  // Spend the points first so the balance can't be used twice, and give them
  // back if the order can't be saved.
  const _id = new mongoose.Types.ObjectId();
  if (quote.pointsRedeemed) await loyalty.redeem(user._id, quote.pointsRedeemed, _id);

  let order;
  try {
    order = await Order.create({
      _id,
      user: user._id,
      ...quote,
      pointsEarned: pointsToEarn,
      deliveryDistance: delivery.km != null ? { km: delivery.km, source: delivery.source } : undefined,
      note: (note || "").toString().slice(0, 300),
      paymentMethod,
      paymentInfo,
      history: [{ status: "Pending", by: "customer", note: paymentMethod === "cod" ? "Cash on delivery" : "Paid online" }],
      deliveryAddress: {
        label: address.label,
        addressLine: address.addressLine,
        landmark: address.landmark,
        city: address.city,
        state: address.state,
        pincode: address.pincode,
        location: address.location,
      },
    });
  } catch (err) {
    if (quote.pointsRedeemed) await loyalty.restoreForOrder({ _id }).catch(() => {});
    throw err;
  }

  address.lastUsed = new Date();
  await address.save();

  const full = await loadOrder(order._id);
  emitOrderUpdate(full, { isNew: true });
  notifyOrderPlaced(full);
  return full;
}

const invoiceAttachment = async (order) => {
  const pdf = await generateInvoiceBuffer(order).catch(() => null);
  return pdf ? [{ filename: `invoice-${order._id.toString().slice(-6).toUpperCase()}.pdf`, content: pdf }] : [];
};

// Customer gets the confirmation with the invoice; the admin gets a heads-up.
function notifyOrderPlaced(order) {
  invoiceAttachment(order).then((attachments) =>
    sendEmailLater({
      to: order.user?.email,
      subject: templates.subjects.placed(order),
      html: templates.customerOrderPlaced(order),
      attachments,
    })
  ).catch((err) => console.error("✉️  Order confirmation failed:", err.message));
  sendEmailLater({
    to: process.env.ADMIN_EMAIL,
    subject: templates.subjects.adminNew(order),
    html: templates.adminNewOrder(order),
  });
}

// Only the closing statuses are emailed; the order page shows the others live.
// Delivered carries the final invoice (now marked paid for cash orders).
const EMAILED_STATUSES = ["Delivered", "Cancelled"];

function notifyStatusChange(order) {
  if (!EMAILED_STATUSES.includes(order.status) || !order.user?.email) return;
  (order.status === "Delivered" ? invoiceAttachment(order) : Promise.resolve([]))
    .then((attachments) =>
      sendEmailLater({
        to: order.user.email,
        subject: templates.subjects.status(order),
        html: templates.customerStatusChanged(order),
        attachments,
      })
    )
    .catch((err) => console.error("✉️  Status email failed:", err.message));
}

module.exports = { quoteItems, priceBreakdown, addressFor, createOrder, loadOrder, POPULATE, notifyOrderPlaced, notifyStatusChange };
