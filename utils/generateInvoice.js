const PDFDocument = require("pdfkit");
const { APP_NAME } = require("../config/constants");

// PDFKit's built-in fonts can't draw the rupee sign, so amounts use "Rs.".
const money = (n) => `Rs. ${Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

exports.generateInvoiceBuffer = (order) =>
  new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 50, size: "A4" });
    const chunks = [];
    doc.on("data", (c) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    const ink = "#1f1b16";
    const muted = "#8a8073";
    const gold = "#9a7b4f";
    const left = 50;
    const right = 545;

    doc.font("Times-Roman").fontSize(26).fillColor(ink).text(APP_NAME.toUpperCase(), left, 50, { characterSpacing: 4 });
    doc.font("Helvetica").fontSize(9).fillColor(gold).text("KITCHEN & PANTRY", left, 82, { characterSpacing: 2 });
    doc.font("Helvetica-Bold").fontSize(11).fillColor(ink).text("TAX INVOICE", left, 50, { align: "right" });
    doc.font("Helvetica").fontSize(9).fillColor(muted)
      .text(`Invoice #${order._id.toString().slice(-8).toUpperCase()}`, left, 66, { align: "right" })
      .text(new Date(order.createdAt).toLocaleString("en-IN"), { align: "right" });

    doc.moveTo(left, 110).lineTo(right, 110).strokeColor("#e7dccb").stroke();

    const a = order.deliveryAddress || {};
    doc.font("Helvetica-Bold").fontSize(9).fillColor(gold).text("BILLED TO", left, 128);
    doc.font("Helvetica").fontSize(10).fillColor(ink)
      .text(order.user?.name || "", left, 142)
      .fillColor(muted)
      .text(order.user?.email || "")
      .text([a.addressLine, a.landmark].filter(Boolean).join(", "), { width: 260 })
      .text(`${a.city || ""}, ${a.state || ""} ${a.pincode || ""}`);

    doc.font("Helvetica-Bold").fontSize(9).fillColor(gold).text("PAYMENT", 350, 128);
    doc.font("Helvetica").fontSize(10).fillColor(ink)
      .text(order.paymentMethod === "cod" ? "Cash on delivery" : "Paid online", 350, 142)
      .fillColor(muted)
      .text(`Status: ${order.paymentInfo?.status || (order.paymentMethod === "cod" ? "Pending" : "Paid")}`)
      .text(order.paymentInfo?.paymentId || "");

    let y = 230;
    doc.font("Helvetica-Bold").fontSize(9).fillColor(muted);
    doc.text("ITEM", left, y).text("QTY", 330, y, { width: 40, align: "right" })
      .text("PRICE", 380, y, { width: 75, align: "right" }).text("AMOUNT", 465, y, { width: 80, align: "right" });
    y += 16;
    doc.moveTo(left, y).lineTo(right, y).strokeColor("#e7dccb").stroke();
    y += 10;

    doc.font("Helvetica").fontSize(10).fillColor(ink);
    for (const i of order.items) {
      const name = [i.name || i.menuItem?.name || "Item", i.variant].filter(Boolean).join(" (") + (i.variant ? ")" : "");
      const unit = i.unitPrice ?? i.menuItem?.finalPrice ?? 0;
      doc.text(name, left, y, { width: 270 });
      doc.text(String(i.quantity), 330, y, { width: 40, align: "right" })
        .text(money(unit), 380, y, { width: 75, align: "right" })
        .text(money(unit * i.quantity), 465, y, { width: 80, align: "right" });
      y += Math.max(20, doc.heightOfString(name, { width: 270 }) + 8);
    }

    doc.moveTo(330, y).lineTo(right, y).strokeColor("#e7dccb").stroke();
    y += 10;
    const line = (label, value, bold) => {
      doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(bold ? 12 : 10).fillColor(bold ? ink : muted);
      doc.text(label, 330, y, { width: 125 }).text(value, 455, y, { width: 90, align: "right" });
      y += bold ? 22 : 16;
    };
    if (order.subtotal != null) {
      line("Subtotal", money(order.subtotal));
      if (order.prepaidDiscount) line("Pay-online offer", `- ${money(order.prepaidDiscount)}`);
      if (order.couponDiscount) line(`Coupon ${order.coupon?.code || ""}`.trim(), `- ${money(order.couponDiscount)}`);
      line("Delivery", order.deliveryFee ? money(order.deliveryFee) : "Free");
      if (order.tax) line("Taxes", money(order.tax));
      if (order.pointsRedeemed) line("Loyalty points used", `- ${money(order.pointsRedeemed)}`);
      if (order.duesCollected) line("Dues from an earlier order", money(order.duesCollected));
    }
    line("Total", money(order.totalPrice), true);

    doc.font("Helvetica").fontSize(9).fillColor(muted)
      .text(`Thank you for dining with ${APP_NAME}. This is a computer generated invoice.`, left, 760, { align: "center", width: right - left });
    doc.end();
  });
