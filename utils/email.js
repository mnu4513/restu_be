const { Resend } = require("resend");
const { APP_NAME } = require("../config/constants");

const enabled = process.env.EMAIL_DISABLED !== "true" && !!process.env.RESEND_API_KEY;
const resend = enabled ? new Resend(process.env.RESEND_API_KEY) : null;
const FROM = process.env.MAIL_FROM || `${APP_NAME} <onboarding@resend.dev>`;

exports.emailEnabled = enabled;

// Sends an email and reports whether it went out. It never throws, so a mail
// problem can't break an order or a status change.
exports.sendEmail = async ({ to, subject, html, attachments = [] }) => {
  if (!to) return false;
  if (!enabled) {
    console.log(`✉️  [email off] to=${to} subject="${subject}"`);
    return false;
  }
  try {
    const { error } = await resend.emails.send({
      from: FROM,
      to,
      subject,
      html,
      attachments: attachments.map((a) => ({ filename: a.filename, content: a.content })),
    });
    if (error) {
      console.error("✉️  Email rejected:", error.message || error);
      return false;
    }
    return true;
  } catch (err) {
    console.error("✉️  Email failed:", err.message);
    return false;
  }
};

// Fire-and-forget variant for notifications that shouldn't delay the response.
exports.sendEmailLater = (message) => {
  exports.sendEmail(message).catch(() => {});
};
