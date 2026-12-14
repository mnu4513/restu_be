const { APP_NAME } = require("../config/constants");

const SITE = process.env.CLIENT_URL || "https://restu.sbs";
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const money = (n) => `₹${Number(n || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
const shortId = (order) => order._id.toString().slice(-6).toUpperCase();

const itemName = (i) => i.name || i.menuItem?.name || "Item";
const itemPrice = (i) => i.unitPrice ?? i.menuItem?.finalPrice ?? 0;

const layout = (title, body) => `
<div style="margin:0;padding:32px 12px;background:#f4efe6;font-family:Georgia,'Times New Roman',serif;color:#1f1b16">
  <div style="max-width:600px;margin:auto;background:#fffdf9;border:1px solid #e7dccb">
    <div style="padding:28px 32px;border-bottom:1px solid #e7dccb;text-align:center">
      <div style="font-size:26px;letter-spacing:6px;text-transform:uppercase">${esc(APP_NAME)}</div>
      <div style="font-family:Arial,sans-serif;font-size:11px;letter-spacing:3px;color:#9a7b4f;margin-top:6px;text-transform:uppercase">Kitchen &amp; Pantry</div>
    </div>
    <div style="padding:32px">
      <h1 style="font-weight:normal;font-size:24px;margin:0 0 16px">${title}</h1>
      <div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.6;color:#4a4238">${body}</div>
    </div>
    <div style="padding:18px;text-align:center;font-family:Arial,sans-serif;font-size:12px;color:#9a8f80;border-top:1px solid #e7dccb">
      <a href="${SITE}" style="color:#9a7b4f;text-decoration:none">${esc(APP_NAME)}</a> · This is an automated message
    </div>
  </div>
</div>`;

const itemsTable = (order) => `
<table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin:16px 0">
  ${order.items
    .map(
      (i) => `<tr>
    <td style="padding:10px 0;border-bottom:1px solid #eee5d8">${esc(itemName(i))} <span style="color:#9a8f80">× ${i.quantity}</span></td>
    <td style="padding:10px 0;border-bottom:1px solid #eee5d8;text-align:right">${money(itemPrice(i) * i.quantity)}</td>
  </tr>`
    )
    .join("")}
  ${order.subtotal != null ? `<tr><td style="padding:8px 0;color:#9a8f80">Subtotal</td><td style="text-align:right;color:#9a8f80">${money(order.subtotal)}</td></tr>
  <tr><td style="padding:4px 0;color:#9a8f80">Delivery</td><td style="text-align:right;color:#9a8f80">${order.deliveryFee ? money(order.deliveryFee) : "Free"}</td></tr>
  <tr><td style="padding:4px 0;color:#9a8f80">Taxes</td><td style="text-align:right;color:#9a8f80">${money(order.tax)}</td></tr>` : ""}
  <tr><td style="padding:12px 0;font-weight:bold;color:#1f1b16">Total</td><td style="padding:12px 0;text-align:right;font-weight:bold;color:#1f1b16">${money(order.totalPrice)}</td></tr>
</table>`;

const addressBlock = (a = {}) =>
  `<p style="margin:0;color:#6b6155">${esc(a.addressLine)}${a.landmark ? `, ${esc(a.landmark)}` : ""}<br>${esc(a.city)}, ${esc(a.state)} ${esc(a.pincode)}</p>`;

const button = (href, label) =>
  `<p style="margin:24px 0 0"><a href="${href}" style="display:inline-block;background:#1f1b16;color:#fffdf9;padding:12px 22px;text-decoration:none;letter-spacing:1px;font-size:13px">${label}</a></p>`;

exports.subjects = {
  placed: (o) => `Your ${APP_NAME} order #${shortId(o)} is confirmed`,
  adminNew: (o) => `New order #${shortId(o)} · ${money(o.totalPrice)}`,
  status: (o) => `Order #${shortId(o)}: ${o.status}`,
};

exports.customerOrderPlaced = (order) =>
  layout(
    `Thank you, ${esc(order.user?.name?.split(" ")[0])}.`,
    `<p>We've received order <b>#${shortId(order)}</b> and the kitchen will confirm it shortly.
     Payment: <b>${order.paymentMethod === "cod" ? "Cash on delivery" : "Paid online"}</b>.</p>
     ${itemsTable(order)}
     <p style="margin:0 0 4px;font-weight:bold;color:#1f1b16">Delivering to</p>${addressBlock(order.deliveryAddress)}
     ${button(`${SITE}/orders`, "TRACK YOUR ORDER")}`
  );

exports.adminNewOrder = (order) =>
  layout(
    `New order #${shortId(order)}`,
    `<p><b>${esc(order.user?.name)}</b> · ${esc(order.user?.email)} · ${esc(order.user?.number)}<br>
     ${order.paymentMethod === "cod" ? "Cash on delivery" : "Paid online"}</p>
     ${order.note ? `<p style="background:#f4efe6;padding:10px 12px"><b>Note:</b> ${esc(order.note)}</p>` : ""}
     ${itemsTable(order)}${addressBlock(order.deliveryAddress)}
     ${button(`${SITE}/admin/orders`, "OPEN ORDERS")}`
  );

const STATUS_COPY = {
  Accepted: "The kitchen has accepted your order.",
  Preparing: "Your order is being prepared.",
  "Out for Delivery": "Your order is on its way.",
  Delivered: "Your order has been delivered. Enjoy!",
  Cancelled: "Your order has been cancelled. If you paid online, the refund will reach you in 5–7 working days.",
};

exports.customerStatusChanged = (order) =>
  layout(
    `Order #${shortId(order)}: ${esc(order.status)}`,
    `<p>${STATUS_COPY[order.status] || `Your order status is now ${esc(order.status)}.`}</p>
     ${itemsTable(order)}${button(`${SITE}/orders`, "VIEW ORDER")}`
  );

exports.otpEmail = (name, otp) =>
  layout(
    `Welcome, ${esc(name)}.`,
    `<p>Use this code to verify your email. It expires in 10 minutes.</p>
     <p style="font-family:Georgia,serif;font-size:34px;letter-spacing:10px;color:#1f1b16;margin:20px 0">${otp}</p>
     <p style="color:#9a8f80">If you didn't ask for this, you can ignore this email.</p>`
  );
