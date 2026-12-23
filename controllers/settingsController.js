const { handle } = require("../utils/http");
const { PRICING } = require("../config/constants");
const { getStoreLocation, setStoreLocation } = require("../services/store");
const hours = require("../services/hours");
const rupeeDeal = require("../services/rupeeDeal");
const { emitStoreStatus } = require("../socket");

const current = async () => {
  const status = await hours.status();
  return { storeLocation: await getStoreLocation(), delivery: PRICING.delivery, hours: status.hours, store: status, rupeeDeal: await rupeeDeal.settings() };
};

// GET /api/admin/settings -> { storeLocation, delivery, hours, store, rupeeDeal }
exports.getSettings = handle(async (_req, res) => {
  res.json(await current());
});

// PUT /api/admin/settings { storeLocation?: { lat, lng }, hours?: { open: "11:00", close: "23:00" },
//                           rupeeDeal?: { active, from, onlineOnly, items: [menuId] } }
// Moving the store re-measures each address the next time it is used.
exports.updateSettings = handle(async (req, res) => {
  if (req.body.storeLocation !== undefined) await setStoreLocation(req.body.storeLocation);
  if (req.body.hours !== undefined) {
    await hours.setHours(req.body.hours);
    emitStoreStatus(await hours.status());
  }
  if (req.body.rupeeDeal !== undefined) await rupeeDeal.save(req.body.rupeeDeal || {});
  res.json(await current());
});
