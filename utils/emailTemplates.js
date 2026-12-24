const { APP_NAME, LOYALTY } = require("../config/constants");

// Links in emails point at the storefront: SITE_URL, else the first CLIENT_URL entry.
const SITE = (
  process.env.SITE_URL ||
  (process.env.CLIENT_URL || "").split(",").map((s) => s.trim()).find((s) => /^https?:\/\//.test(s)) ||
  "https://www.restu.sbs"
).replace(/\/+$/, "");
const orderLink = (order) => `${SITE}/orders/${order._id}`;
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const money = (n) => `₹${Number(n || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
const shortId = (order) => order._id.toString().slice(-6).toUpperCase();

const itemName = (i) => [i.name || i.menuItem?.name || "Item", i.variant ? `(${i.variant})` : ""].filter(Boolean).join(" ");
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
  ${order.prepaidDiscount ? `<tr><td style="padding:4px 0;color:#2f5d46">Pay-online offer</td><td style="text-align:right;color:#2f5d46">−${money(order.prepaidDiscount)}</td></tr>` : ""}
  ${order.couponDiscount ? `<tr><td style="padding:4px 0;color:#2f5d46">Coupon ${esc(order.coupon?.code || "")}</td><td style="text-align:right;color:#2f5d46">−${money(order.couponDiscount)}</td></tr>` : ""}
  <tr><td style="padding:4px 0;color:#9a8f80">Delivery</td><td style="text-align:right;color:#9a8f80">${order.deliveryFee ? money(order.deliveryFee) : "Free"}</td></tr>
  ${order.tax ? `<tr><td style="padding:4px 0;color:#9a8f80">Taxes</td><td style="text-align:right;color:#9a8f80">${money(order.tax)}</td></tr>` : ""}
  ${order.pointsRedeemed ? `<tr><td style="padding:4px 0;color:#2f5d46">Loyalty points used</td><td style="text-align:right;color:#2f5d46">−${money(order.pointsRedeemed)}</td></tr>` : ""}
  ${order.duesCollected ? `<tr><td style="padding:4px 0;color:#9a8f80">Dues from an earlier order</td><td style="text-align:right;color:#9a8f80">${money(order.duesCollected)}</td></tr>` : ""}` : ""}
  <tr><td style="padding:12px 0;font-weight:bold;color:#1f1b16">Total</td><td style="padding:12px 0;text-align:right;font-weight:bold;color:#1f1b16">${money(order.totalPrice)}</td></tr>
</table>`;

const addressBlock = (a = {}) =>
  `<p style="margin:0;color:#6b6155">${esc(a.addressLine)}${a.landmark ? `, ${esc(a.landmark)}` : ""}<br>${esc(a.city)}, ${esc(a.state)} ${esc(a.pincode)}</p>`;

const button = (href, label) =>
  `<p style="margin:24px 0 0"><a href="${href}" style="display:inline-block;background:#1f1b16;color:#fffdf9;padding:12px 22px;text-decoration:none;letter-spacing:1px;font-size:13px">${label}</a></p>`;

exports.subjects = {
  placed: (o) => `Your ${APP_NAME} order #${shortId(o)} is confirmed`,
  adminNew: (o) => `New order #${shortId(o)} · ${money(o.totalPrice)}`,
  status: (o) =>
    o.status === "Delivered" ? `Your ${APP_NAME} order #${shortId(o)} has been delivered` : `Your ${APP_NAME} order #${shortId(o)} was cancelled`,
};

exports.customerOrderPlaced = (order) =>
  layout(
    `Thank you, ${esc(order.user?.name?.split(" ")[0])}.`,
    `<p>We've received order <b>#${shortId(order)}</b> and the kitchen will confirm it shortly.
     Payment: <b>${order.paymentMethod === "cod" ? "Cash on delivery" : "Paid online"}</b>. Your invoice is attached.</p>
     ${order.pointsEarned ? `<p style="background:#eef4ef;color:#2f5d46;padding:10px 12px">You'll earn <b>${order.pointsEarned} loyalty points</b> (worth ${money(order.pointsEarned)}) when this order is delivered.</p>` : ""}
     ${order.cashback ? `<p style="background:#eef4ef;color:#2f5d46;padding:10px 12px">You'll also get <b>${money(order.cashback)} cashback</b> for paying online, added as points when this order is delivered.</p>` : ""}
     ${itemsTable(order)}
     <p style="margin:0 0 4px;font-weight:bold;color:#1f1b16">Delivering to</p>${addressBlock(order.deliveryAddress)}
     ${button(orderLink(order), "TRACK YOUR ORDER")}`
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


const refundCopy = (order) => {
  const status = order.paymentInfo?.status;
  if (order.paymentMethod === "cod") {
    return order.wasteCharge > 0
      ? `As the food had been prepared, <b>${money(order.wasteCharge)}</b> will be added to your next order, which will need to be paid online. Cash on delivery is turned off for your account; contact us if you think this is a mistake.`
      : order.wasteCharge === 0 && order.deliveryFailure?.decision === "charged"
      ? "Cash on delivery is turned off for your account; contact us if you think this is a mistake."
      : "As it was cash on delivery, nothing was charged.";
  }
  if (status === "Partly refunded") return `We've refunded <b>${money(order.paymentInfo.refundedAmount)}</b> to your original payment method; <b>${money(order.wasteCharge)}</b> was kept for the food that had been prepared.`;
  if (order.wasteCharge > 0 && status === "Paid") return `The <b>${money(order.totalPrice)}</b> you paid covers the food that had been prepared, so there is no refund.`;
  if (status === "Refunded") return `We've refunded <b>${money(order.totalPrice)}</b> to your original payment method. It usually reaches your account in 5–7 working days.`;
  return `You paid online, so our team will refund <b>${money(order.totalPrice)}</b> to your original payment method shortly.`;
};

// Sent only for the two closing statuses; the order page shows the rest live.
exports.customerStatusChanged = (order) => {
  const first = esc(order.user?.name?.split(" ")[0] || "there");
  if (order.status === "Delivered") {
    return layout(
      `Enjoy your meal, ${first}.`,
      `<p>Order <b>#${shortId(order)}</b> was delivered${order.deliveryPerson?.name ? ` by ${esc(order.deliveryPerson.name)}` : ""}.
       ${order.paymentMethod === "cod" ? "Thank you for paying on delivery." : ""} Your final invoice is attached.</p>
       ${itemsTable(order)}
       ${order.pointsEarned ? `<p style="background:#eef4ef;color:#2f5d46;padding:10px 12px"><b>${order.pointsEarned} loyalty points</b> (worth ${money(order.pointsEarned)}) have been added to your account. Use them on your next order within ${LOYALTY.earnValidDays} days.</p>` : ""}
       ${order.cashback ? `<p style="background:#eef4ef;color:#2f5d46;padding:10px 12px"><b>${money(order.cashback)} cashback</b> for paying online is in your account too. Use it on your next order within ${LOYALTY.cashback.validDays} days.</p>` : ""}
       <p>We'd love to cook for you again.</p>
       ${button(`${SITE}/food`, "ORDER AGAIN")}`
    );
  }
  const by = [...(order.history || [])].reverse().find((h) => h.status === "Cancelled" && h.by !== "system")?.by;
  const why = { refused: "it was refused at the door", unreachable: "our rider couldn't reach you" }[order.deliveryFailure?.reason] || "the delivery didn't go through";
  const opening = order.deliveryFailure?.decision
    ? `<p>We couldn't deliver order <b>#${shortId(order)}</b> (${why}), so it has been cancelled.</p>`
    : `<p>Order <b>#${shortId(order)}</b> has been cancelled${by === "customer" ? " as you asked" : order.wasteCharge > 0 ? " as you asked us" : by === "admin" ? " by the kitchen. We're sorry we couldn't serve you this time" : ""}.</p>`;
  return layout(
    `Your order was cancelled.`,
    `${opening}
     <p>${refundCopy(order)}</p>
     ${order.pointsRedeemed ? `<p>The ${order.pointsRedeemed} loyalty points you used are back in your account.</p>` : ""}
     ${itemsTable(order)}
     ${button(orderLink(order), "VIEW ORDER")}`
  );
};

exports.otpEmail = (name, otp) =>
  layout(
    `Welcome, ${esc(name)}.`,
    `<p>Use this code to verify your email. It expires in 10 minutes.</p>
     <p style="font-family:Georgia,serif;font-size:34px;letter-spacing:10px;color:#1f1b16;margin:20px 0">${otp}</p>
     <p style="color:#9a8f80">If you didn't ask for this, you can ignore this email.</p>`
  );

const longDate = (d) => new Date(d).toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Kolkata" });

exports.deletionScheduled = (user) =>
  layout(
    "Your account will be deleted.",
    `<p>Hello ${esc(user.name.split(" ")[0])}, we'll delete your ${esc(APP_NAME)} account on <b>${longDate(user.deleteAt)}</b>, as you asked. Your saved addresses and points go with it.</p>
     <p>Changed your mind, or wasn't this you? Sign in before then and choose <b>Keep my account</b>. If it wasn't you, change your password too.</p>
     ${button(`${SITE}/delete-account`, "KEEP MY ACCOUNT")}`
  );

exports.accountDeleted = (name) =>
  layout(
    "Your account is deleted.",
    `<p>Goodbye ${esc(name.split(" ")[0])}. Your ${esc(APP_NAME)} account, saved addresses and points have been deleted.</p>
     <p>We keep a record of past orders for our accounts, without your name, contact details or street address. We remember your mobile number for one year, only to prevent misuse of offers and cash on delivery.</p>
     <p>You're welcome back any time.</p>`
  );
