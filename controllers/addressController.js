const Address = require("../models/Address");
const { handle, fail, isObjectId } = require("../utils/http");
const { addressDistance } = require("../services/delivery");

const LETTERS = /^[a-zA-Z][a-zA-Z .-]+$/;

const clean = (body, existing = {}) => {
  const a = { ...existing, ...body };
  const out = {
    label: ["Home", "Work", "Other"].includes(a.label) ? a.label : "Home",
    addressLine: String(a.addressLine || "").trim(),
    landmark: String(a.landmark || "").trim().slice(0, 80),
    city: String(a.city || "").trim(),
    state: String(a.state || "").trim(),
    pincode: String(a.pincode || "").trim(),
  };
  if (out.addressLine.length < 10) fail(400, "Please enter the full address (house, street, area)");
  if (out.city.length < 2 || !LETTERS.test(out.city)) fail(400, "Please enter a valid city");
  if (out.state.length < 2 || !LETTERS.test(out.state)) fail(400, "Please enter a valid state");
  if (!/^[1-9][0-9]{5}$/.test(out.pincode)) fail(400, "Pincode must be 6 digits");
  const lat = Number(a.location?.lat);
  const lng = Number(a.location?.lng);
  // The pin is required: delivery is priced by the distance from the store.
  if (!(Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180)) {
    fail(400, "Please pin your location on the map. We use it to work out the delivery distance");
  }
  out.location = { lat, lng };
  return out;
};

const clearDefault = (user) => Address.updateMany({ user, isDefault: true }, { isDefault: false });
const list = (user) => Address.find({ user }).sort({ isDefault: -1, lastUsed: -1 });
const findOwn = async (req) => {
  if (!isObjectId(req.params.id)) fail(404, "Address not found");
  const address = await Address.findOne({ _id: req.params.id, user: req.user._id });
  if (!address) fail(404, "Address not found");
  return address;
};

// Each address carries `distance` from the store; ones not measured yet (saved before
// the store was pinned, or the store moved) are measured here.
exports.getAddresses = handle(async (req, res) => {
  const addresses = await list(req.user._id);
  // One at a time: the public routing server asks for gentle use.
  for (const a of addresses) await addressDistance(a).catch(() => null);
  res.json(addresses);
});

exports.addAddress = handle(async (req, res) => {
  const data = clean(req.body);
  const count = await Address.countDocuments({ user: req.user._id });
  if (count >= 10) fail(400, "You can save up to 10 addresses");
  const isDefault = count === 0 || req.body.isDefault === true;
  if (isDefault) await clearDefault(req.user._id);
  const address = await Address.create({ ...data, user: req.user._id, isDefault });
  await addressDistance(address).catch(() => {});
  res.status(201).json(address);
});

exports.updateAddress = handle(async (req, res) => {
  const address = await findOwn(req);
  Object.assign(address, clean(req.body, address.toObject()));
  if (req.body.isDefault === true && !address.isDefault) {
    await clearDefault(req.user._id);
    address.isDefault = true;
  }
  await address.save();
  await addressDistance(address).catch(() => {});
  res.json(address);
});

exports.setDefaultAddress = handle(async (req, res) => {
  const address = await findOwn(req);
  await clearDefault(req.user._id);
  address.isDefault = true;
  await address.save();
  res.json(address);
});

exports.deleteAddress = handle(async (req, res) => {
  const address = await findOwn(req);
  await address.deleteOne();
  if (address.isDefault) {
    const next = await Address.findOne({ user: req.user._id }).sort({ lastUsed: -1 });
    if (next) {
      next.isDefault = true;
      await next.save();
    }
  }
  res.json({ success: true, message: "Address removed" });
});
