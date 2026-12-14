const Menu = require("../models/Menu");
const Order = require("../models/Order");
const Address = require("../models/Address");
const { PRICING } = require("../config/constants");
const { fail, isObjectId } = require("../utils/http");
const { emitOrderUpdate } = require("../socket");
const { sendEmailLater } = require("../utils/email");
const templates = require("../utils/emailTemplates");
const { generateInvoiceBuffer } = require("../utils/generateInvoice");

const round2 = (n) => Math.round(n * 100) / 100;

const priceBreakdown = (subtotal) => {
  const deliveryFee = subtotal >= PRICING.freeDeliveryAbove ? 0 : PRICING.deliveryFee;
  const tax = round2((subtotal * PRICING.taxPercent) / 100);
  return { subtotal: round2(subtotal), deliveryFee, tax, totalPrice: round2(subtotal + deliveryFee + tax) };
};

// Checks the cart against the live menu and prices it on the server.
// Accepts [{ menuItem | _id, quantity }]. Repeated items are merged.
async function quoteItems(rawItems) {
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

  const totals = priceBreakdown(subtotal);
  if (totals.subtotal < PRICING.minOrder) fail(400, `The minimum order is ₹${PRICING.minOrder}`);
  return { items, ...totals };
}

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

async function createOrder({ user, items, addressId, note, paymentMethod, paymentInfo }) {
  const quote = await quoteItems(items);
  const address = await addressFor(user._id, addressId);

  const order = await Order.create({
    user: user._id,
    ...quote,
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

module.exports = { quoteItems, priceBreakdown, createOrder, loadOrder, POPULATE, notifyOrderPlaced, notifyStatusChange };
