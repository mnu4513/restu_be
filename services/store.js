const Setting = require("../models/Setting");

// Where the store is: deliveries are measured from here. Set by the admin on the
// dashboard; STORE_LAT / STORE_LNG are a fallback until then.
const KEY = "storeLocation";
let cached; // { value, at }
const TTL = 60 * 1000;

const valid = (p) =>
  p && Number.isFinite(p.lat) && Number.isFinite(p.lng) && Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180;

function fromEnv() {
  const p = { lat: Number(process.env.STORE_LAT), lng: Number(process.env.STORE_LNG) };
  return process.env.STORE_LAT && process.env.STORE_LNG && valid(p) ? p : null;
}

async function getStoreLocation() {
  if (cached && Date.now() - cached.at < TTL) return cached.value;
  const doc = await Setting.findOne({ key: KEY }).lean();
  const value = valid(doc?.value) ? { lat: doc.value.lat, lng: doc.value.lng } : fromEnv();
  cached = { value, at: Date.now() };
  return value;
}

async function setStoreLocation(p) {
  const value = { lat: Number(p?.lat), lng: Number(p?.lng) };
  if (!valid(value)) throw Object.assign(new Error("Choose the store's location on the map"), { status: 400 });
  await Setting.updateOne({ key: KEY }, { $set: { value } }, { upsert: true });
  cached = { value, at: Date.now() };
  return value;
}

module.exports = { getStoreLocation, setStoreLocation, validLocation: valid };
