const { handle } = require("../utils/http");
const { PRICING } = require("../config/constants");
const { getStoreLocation, setStoreLocation } = require("../services/store");
const hours = require("../services/hours");
const { emitStoreStatus } = require("../socket");

const current = async () => {
  const status = await hours.status();
  return { storeLocation: await getStoreLocation(), delivery: PRICING.delivery, hours: status.hours, store: status };
};

// GET /api/admin/settings -> { storeLocation, delivery, hours, store }
exports.getSettings = handle(async (_req, res) => {
  res.json(await current());
});

// PUT /api/admin/settings { storeLocation?: { lat, lng }, hours?: { open: "11:00", close: "23:00" } }
// Moving the store re-measures each address the next time it is used.
exports.updateSettings = handle(async (req, res) => {
  if (req.body.storeLocation !== undefined) await setStoreLocation(req.body.storeLocation);
  if (req.body.hours !== undefined) {
    await hours.setHours(req.body.hours);
    emitStoreStatus(await hours.status());
  }
  res.json(await current());
});
