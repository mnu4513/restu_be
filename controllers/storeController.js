const { handle } = require("../utils/http");
const hours = require("../services/hours");
const { emitStoreStatus } = require("../socket");

// GET /api/store/status -> { open, message, opensAt?, closesAt?, hours, override? } (public)
exports.getStatus = handle(async (req, res) => {
  const status = await hours.status();
  // Who changed it is for the team only.
  if (status.override && !["admin", "staff"].includes(req.user?.role)) status.override = { state: status.override.state, until: status.override.until };
  res.json({ success: true, ...status });
});

// PUT /api/store/override { state: "closed" | "open" | "auto", minutes?, untilNext?, reason? }  (admin or staff)
exports.setOverride = handle(async (req, res) => {
  const { state, minutes, untilNext, reason } = req.body || {};
  await hours.setOverride({ state, minutes, untilNext: untilNext === true, reason }, req.user);
  const status = await hours.status();
  emitStoreStatus({ open: status.open, message: status.message, opensAt: status.opensAt, closesAt: status.closesAt, hours: status.hours });
  res.json({ success: true, ...status });
});
