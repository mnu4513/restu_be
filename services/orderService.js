const Menu = require("../models/Menu");
const Order = require("../models/Order");
const Address = require("../models/Address");
const mongoose = require("mongoose");
const { PRICING } = require("../config/constants");
const loyalty = require("./loyalty");
const duesService = require("./dues");
const coupons = require("./coupons");
const rupeeDeal = require("./rupeeDeal");
const costs = require("./costs");
const { readPicks, lineKey, priceUnit } = require("./itemOptions");
const { deliveryFor, deliverable } = require("./delivery");
const { fail, isObjectId } = require("../utils/http");
const { emitOrderUpdate } = require("../socket");
const { sendEmailLater } = require("../utils/email");
const templates = require("../utils/emailTemplates");
const { generateInvoiceBuffer } = require("../utils/generateInvoice");

const round2 = (n) => Math.round(n * 100) / 100;

const priceBreakdown = (subtotal, pointsRedeemed = 0, deliveryFee = 0, { prepaidDiscount = 0, couponDiscount = 0, dues = 0 } = {}) => {
  const tax = round2(((subtotal - prepaidDiscount - couponDiscount) * PRICING.taxPercent) / 100);
  return {
    subtotal: round2(subtotal),
    prepaidDiscount,
    couponDiscount,
    deliveryFee,
    tax,
    pointsRedeemed,
    duesCollected: dues,
    totalPrice: round2(subtotal - prepaidDiscount - couponDiscount + deliveryFee + tax - pointsRedeemed + dues),
  };
};

// The pay-online offer on an items total (0 below its threshold).
const prepaidDiscountOn = (subtotal) => {
  const { percent, from, max } = PRICING.prepaidOffer;
  return percent > 0 && subtotal >= from ? Math.min(round2((subtotal * percent) / 100), max) : 0;
};

// Checks the cart against the live menu and prices it on the server.
// Accepts [{ menuItem | _id, quantity, size?, choices? }] (size and choices are
// ids from the dish's sizes and options). The same dish with the same picks is
// merged into one line.
// With a customer, `usePoints` spends points: true = as many as allowed,
// a number = exactly that many (fails if no longer available).
// `address` (a saved Address) prices delivery by distance; with `strict` an address
// we can't deliver to fails instead of being reported in `delivery`.
// `counter` prices an in-store sale: no minimum, no delivery, no points spent, and
// items marked sold out online can still be sold (the customer has one in hand).
// A customer's unpaid dues are added (`dues` overrides the amount, once
// createOrder has claimed them).
// `paymentMethod` "online" gets the pay-online offer on bigger orders.
// `coupon` is a code: it applies only if it saves more than the pay-online offer
// (they never stack), and then there's no ₹1 item either. An unusable code is
// reported in `coupon.error`, or fails with `strict`.
// `dealItem` is the menu id of the item picked for ₹1 (see rupeeDeal.forBag). It
// joins the bill, but delivery, points and the minimum go by the rest of the bag.
async function quoteItems(rawItems, { user, usePoints, address, strict = false, counter = false, paymentMethod = "online", dues, coupon: couponCode, dealItem } = {}) {
  if (!Array.isArray(rawItems) || rawItems.length === 0) fail(400, "Your bag is empty");
  if (rawItems.length > 50) fail(400, "Too many different items in one order");

  const lines = new Map();
  for (const raw of rawItems) {
    const id = String(raw?.menuItem?._id || raw?.menuItem || raw?._id || "");
    const qty = Number(raw?.quantity);
    if (!isObjectId(id)) fail(400, "An item in your bag is invalid");
    if (!Number.isInteger(qty) || qty < 1 || qty > 50) fail(400, "Quantities must be between 1 and 50");
    const picks = readPicks(raw);
    const key = lineKey(id, picks);
    const line = lines.get(key) || { id, picks, quantity: 0 };
    line.quantity += qty;
    if (line.quantity > 50) fail(400, "Quantities must be between 1 and 50");
    lines.set(key, line);
  }

  const products = await Menu.find({ _id: { $in: [...new Set([...lines.values()].map((l) => l.id))] } });
  const byId = new Map(products.map((p) => [p._id.toString(), p]));

  let subtotal = 0;
  const items = [];
  for (const { id, picks, quantity } of lines.values()) {
    const p = byId.get(id);
    if (!p) fail(404, "An item in your bag is no longer on the menu");
    if (!p.isAvailable && !counter) fail(409, `${p.name} is sold out right now`);
    const { unitPrice, size, choices, variant } = priceUnit(p, picks);
    subtotal += unitPrice * quantity;
    items.push({ menuItem: p._id, name: p.name, thumbnail: p.thumbnail, category: p.category, unitPrice, quantity, size, choices, variant });
  }

  subtotal = round2(subtotal);
  if (counter) {
    return { items, ...priceBreakdown(subtotal), pointsToEarn: loyalty.pointsToEarn(items, subtotal) };
  }
  if (subtotal < PRICING.minOrder) fail(400, `The minimum order is ₹${PRICING.minOrder}`);

  const customer = user && user.role === "user";
  const offAmount = prepaidDiscountOn(subtotal);
  let prepaidDiscount = paymentMethod === "cod" ? 0 : offAmount;

  // A coupon or the pay-online offer, whichever saves more (the offer on a tie,
  // so the coupon isn't used up for nothing).
  let couponDiscount = 0;
  let coupon = null;
  if (couponCode) {
    try {
      const found = await coupons.evaluate(couponCode, { user, subtotal, paymentMethod });
      const applied = found.discount > prepaidDiscount;
      coupon = {
        id: found.coupon._id,
        code: found.coupon.code,
        description: found.coupon.description,
        discount: found.discount,
        applied,
        message: applied ? null : `The ${PRICING.prepaidOffer.percent}% pay-online offer saves you more, so it's used instead and your code is kept for later`,
      };
      if (applied) {
        couponDiscount = found.discount;
        prepaidDiscount = 0;
      }
    } catch (err) {
      if (strict) throw err;
      coupon = { code: coupons.normalize(couponCode), applied: false, error: err.message };
    }
  }

  const { deal, line: dealLine } = await rupeeDeal.forBag({
    itemId: dealItem,
    subtotal,
    hasCoupon: Boolean(coupon?.applied),
    strict,
  });

  const available = customer ? await loyalty.balance(user._id) : 0;
  // Points can't pay for more than their share of what's left after discounts.
  const maxRedeemable = loyalty.maxRedeemable(subtotal - prepaidDiscount - couponDiscount, available);
  let pointsRedeemed = 0;
  if (customer && usePoints === true) pointsRedeemed = maxRedeemable;
  else if (customer && Number(usePoints) > 0) {
    pointsRedeemed = Math.floor(Number(usePoints));
    if (pointsRedeemed > maxRedeemable) fail(409, "Your points balance changed. Please review your order and try again");
  }

  const delivery = await deliveryFor(subtotal, address);
  if (strict && !address) fail(400, "Please choose a delivery address");
  if (strict && !deliverable(delivery)) fail(400, delivery.message);

  const owed = customer ? (dues !== undefined ? { amount: dues, dues: [] } : await duesService.openFor(user._id)) : { amount: 0, dues: [] };

  const totals = priceBreakdown(subtotal + (dealLine?.unitPrice || 0), pointsRedeemed, delivery.fee, { prepaidDiscount, couponDiscount, dues: owed.amount });
  return {
    items: dealLine ? [...items, dealLine] : items,
    ...totals,
    delivery,
    deal,
    // The pay-online offer, so a cash-on-delivery quote can say what paying online saves.
    offer: { ...PRICING.prepaidOffer, saves: offAmount, applied: prepaidDiscount > 0 },
    coupon,
    // Discounts don't earn points, so they come off what earns.
    pointsToEarn: loyalty.pointsToEarn(items, subtotal, pointsRedeemed + prepaidDiscount + couponDiscount),
    points: customer ? { balance: available, maxRedeemable } : null,
    dues: customer ? owed : null,
    cod: customer ? { allowed: !user.cod?.blocked, reason: user.cod?.blocked ? user.cod.reason || "Cash on delivery is turned off for your account" : null } : null,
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
  { path: "deliveryPerson", select: "name number" },
  { path: "items.menuItem", select: "name thumbnail price discount finalPrice category unit isVeg isAvailable sizes options" },
];

const loadOrder = (id) => Order.findById(id).populate(POPULATE);

async function createOrder({ user, items, addressId, note, paymentMethod, paymentInfo, usePoints, coupon: couponCode, dealItem }) {
  if (paymentMethod === "cod" && user.cod?.blocked) {
    fail(403, `Cash on delivery is turned off for your account: ${user.cod.reason || "an earlier order wasn't accepted"}. Please pay online`);
  }
  const address = await addressFor(user._id, addressId);
  const _id = new mongoose.Types.ObjectId();
  // Move unpaid dues onto this order first, so two checkouts can't both collect
  // them, and give them back if the order isn't saved.
  const dues = await duesService.claim(user._id, _id);
  let priced;
  try {
    priced = await quoteItems(items, { user, usePoints, address, strict: true, paymentMethod, dues, coupon: couponCode, dealItem });
  } catch (err) {
    await duesService.reopen(_id);
    throw err;
  }
  // Only the order's own fields are saved.
  const { points: _points, pointsToEarn, delivery, deal: _deal, offer: _offer, dues: _dues, cod: _cod, coupon, ...quote } = priced;
  const usedCoupon = coupon?.applied ? coupon : null;

  // Take the coupon use and spend the points first so neither can be used twice,
  // and give them back if the order can't be saved.
  try {
    if (usedCoupon) await coupons.claim(usedCoupon.id, user, _id, usedCoupon.discount);
    if (quote.pointsRedeemed) await loyalty.redeem(user._id, quote.pointsRedeemed, _id);
  } catch (err) {
    await coupons.release(_id).catch(() => {});
    await duesService.reopen(_id);
    throw err;
  }

  let order;
  try {
    order = await Order.create({
      _id,
      user: user._id,
      ...quote,
      costs: await costs.forLines(quote.items),
      coupon: usedCoupon ? { id: usedCoupon.id, code: usedCoupon.code } : undefined,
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
    await coupons.release(_id).catch(() => {});
    await duesService.reopen(_id).catch(() => {});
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
