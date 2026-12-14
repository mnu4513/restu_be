const { Resend } = require("resend");
const nodemailer = require("nodemailer");
const { APP_NAME } = require("../config/constants");

// Two ways to send, tried in order:
//  1. Resend (HTTPS API). Without a verified domain in MAIL_FROM, Resend only
//     delivers to the account owner's own address, so it can refuse other people.
//  2. SMTP (Gmail by default) using EMAIL_USER / EMAIL_PASS (an app password).
const off = process.env.EMAIL_DISABLED === "true";

const resend = !off && process.env.RESEND_API_KEY ? new Resend(process.env.RESEND_API_KEY) : null;
const RESEND_FROM = process.env.MAIL_FROM || `${APP_NAME} <onboarding@resend.dev>`;

const smtpUser = process.env.SMTP_USER || process.env.EMAIL_USER;
const smtpPass = process.env.SMTP_PASS || process.env.EMAIL_PASS;
const smtp =
  !off && smtpUser && smtpPass
    ? nodemailer.createTransport({
        ...(process.env.SMTP_HOST
          ? { host: process.env.SMTP_HOST, port: Number(process.env.SMTP_PORT) || 587, secure: Number(process.env.SMTP_PORT) === 465 }
          : { service: "gmail" }),
        auth: { user: smtpUser, pass: smtpPass },
        // Fail fast if the host blocks outgoing SMTP, so requests don't hang.
        connectionTimeout: 10000,
        greetingTimeout: 10000,
        socketTimeout: 20000,
      })
    : null;
const SMTP_FROM = process.env.SMTP_FROM || `${APP_NAME} <${smtpUser}>`;

exports.emailEnabled = !!(resend || smtp);

const viaResend = async ({ to, subject, html, attachments }) => {
  const { error } = await resend.emails.send({
    from: RESEND_FROM,
    to,
    subject,
    html,
    attachments: attachments.map((a) => ({ filename: a.filename, content: a.content })),
  });
  if (error) throw new Error(error.message || String(error));
};

const viaSmtp = ({ to, subject, html, attachments }) =>
  smtp.sendMail({
    from: SMTP_FROM,
    to,
    subject,
    html,
    attachments: attachments.map((a) => ({ filename: a.filename, content: a.content })),
  });

const providers = [resend && ["resend", viaResend], smtp && ["smtp", viaSmtp]].filter(Boolean);

// Hosts such as Render's free plan block outgoing SMTP. After a connection
// failure, skip SMTP for a while instead of making every request wait.
const CONNECTION_ERRORS = new Set(["ETIMEDOUT", "ECONNREFUSED", "ECONNRESET", "ESOCKET", "ECONNECTION", "EDNS", "ENETUNREACH"]);
const pausedUntil = {};

// Sends an email and reports whether it went out. It never throws, so a mail
// problem can't break an order or a status change.
exports.sendEmail = async ({ to, subject, html, attachments = [] }) => {
  if (!to) return false;
  if (!providers.length) {
    console.log(`✉️  [email off] to=${to} subject="${subject}"`);
    return false;
  }
  for (const [name, send] of providers) {
    if (pausedUntil[name] > Date.now()) continue;
    try {
      await send({ to, subject, html, attachments });
      return true;
    } catch (err) {
      console.error(`✉️  ${name} could not send "${subject}":`, (err.message || "").slice(0, 200));
      if (name === "smtp" && CONNECTION_ERRORS.has(err.code)) pausedUntil.smtp = Date.now() + 30 * 60 * 1000;
    }
  }
  return false;
};

// Fire-and-forget variant for notifications that shouldn't delay the response.
exports.sendEmailLater = (message) => {
  exports.sendEmail(message).catch(() => {});
};
