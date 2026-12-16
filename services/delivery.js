const { PRICING } = require("../config/constants");
const { getStoreLocation, validLocation } = require("./store");
const { measure } = require("./distance");

const RULES = PRICING.delivery;
// A failed road lookup is retried after this long instead of keeping the estimate.
const RETRY_ESTIMATE_MS = 10 * 60 * 1000;

const keyOf = (store, pin) => [store.lat, store.lng, pin.lat, pin.lng].map((n) => n.toFixed(6)).join(",");

// Distance from the store to a saved address, measured once and kept on the address
// until the address pin or the store moves. -> { km, source } or null (no pin / no store).
async function addressDistance(address) {
  const pin = address?.location;
  if (!pin || !validLocation({ lat: pin.lat, lng: pin.lng })) return null;
  const store = await getStoreLocation();
  if (!store) return null;
  const key = keyOf(store, pin);
  const saved = address.distance;
  const fresh = saved?.key === key && (saved.source === "road" || Date.now() - new Date(saved.at) < RETRY_ESTIMATE_MS);
  if (fresh) return { km: saved.km, source: saved.source };

  const d = await measure(store, pin);
  address.distance = { ...d, key, at: new Date() };
  if (typeof address.save === "function") await address.save().catch((err) => console.error("Couldn't save address distance:", err.message));
  return d;
}

// The fee for an items total at a distance in km.
function feeFor(subtotal, km) {
  if (subtotal < RULES.smallOrderBelow) return RULES.smallOrderFee;
  if (km <= RULES.freeWithinKm) return 0;
  if (subtotal >= RULES.bigOrderFrom) return RULES.bigOrderFarFee;
  return RULES.perExtraKm * Math.ceil(km - RULES.freeWithinKm);
}

// Delivery for a bag going to an address (or to no address yet).
// -> { fee, km, source, status, message }
//   status "ok": deliverable; "no-address": none chosen yet (fee is the lowest it can be);
//   "no-pin": the address has no map pin; "too-far": beyond maxKm;
//   "no-store": the store's location isn't set, so distance is ignored.
async function deliveryFor(subtotal, address) {
  const base = subtotal < RULES.smallOrderBelow ? RULES.smallOrderFee : 0;
  if (!address) return { fee: base, km: null, source: null, status: "no-address", message: null };
  if (!address.location || !validLocation({ lat: address.location.lat, lng: address.location.lng })) {
    return { fee: base, km: null, source: null, status: "no-pin", message: "Add a map pin to this address so we can work out the delivery distance" };
  }
  const d = await addressDistance(address);
  if (!d) {
    console.warn("🏪 Store location isn't set: delivery is priced as if within", RULES.freeWithinKm, "km");
    return { fee: base, km: null, source: null, status: "no-store", message: null };
  }
  if (d.km > RULES.maxKm) {
    return { fee: base, km: d.km, source: d.source, status: "too-far", message: `This address is about ${d.km} km away. We deliver up to ${RULES.maxKm} km from the store` };
  }
  return { fee: feeFor(subtotal, d.km), km: d.km, source: d.source, status: "ok", message: null };
}

const deliverable = (delivery) => delivery.status === "ok" || delivery.status === "no-store";

module.exports = { addressDistance, deliveryFor, feeFor, deliverable, RULES };
