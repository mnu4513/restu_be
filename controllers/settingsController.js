const { handle } = require("../utils/http");
const { PRICING } = require("../config/constants");
const { getStoreLocation, setStoreLocation } = require("../services/store");

// GET /api/admin/settings -> { storeLocation, delivery }
exports.getSettings = handle(async (_req, res) => {
  res.json({ storeLocation: await getStoreLocation(), delivery: PRICING.delivery });
});

// PUT /api/admin/settings { storeLocation: { lat, lng } }
// Moving the store re-measures each address the next time it is used.
exports.updateSettings = handle(async (req, res) => {
  const storeLocation = await setStoreLocation(req.body.storeLocation);
  res.json({ storeLocation, delivery: PRICING.delivery });
});
