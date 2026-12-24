const Menu = require("../models/Menu");
const { handle, fail, escapeRegex, isObjectId } = require("../utils/http");
const { CATEGORIES } = require("../config/constants");
const barcodes = require("../services/barcode");
const costs = require("../services/costs");
const suggestions = require("../services/suggestions");
const menuCache = require("../services/menuCache");

const byName = new Intl.Collator("en").compare;
const newest = (a, b) => (b.createdAt || 0) - (a.createdAt || 0);
const SORTS = new Map([
  ["featured", (a, b) => Boolean(b.isFeatured) - Boolean(a.isFeatured) || newest(a, b)],
  ["newest", newest],
  ["price_asc", (a, b) => a.finalPrice - b.finalPrice],
  ["price_desc", (a, b) => b.finalPrice - a.finalPrice],
  ["name", (a, b) => byName(a.name, b.name)],
]);
// Settles ties, so pages neither repeat nor miss items.
const byId = (a, b) => (String(a._id) < String(b._id) ? -1 : 1);

const PAGE_MAX = 60;
// What a page of items leaves out.
const listed = ({ images, barcode, createdAt, updatedAt, __v, ...item }) => item;

// GET /api/menu?category=&subCategory=&q=&veg=1&featured=1&available=1&sort=
// -> every matching item. With `limit` (and `skip`), one page of them instead, sold-out
// ones last: { items, total }, plus on the first page the category's `subCategories`.
exports.getMenu = handle(async (req, res) => {
  const { category, subCategory, q, veg, featured, available, sort } = req.query;
  if (category && !CATEGORIES[category]) fail(400, "Unknown category");
  const words = q ? new RegExp(escapeRegex(String(q).trim().slice(0, 60)), "i") : null;
  const menu = (await menuCache.all()).filter((m) => !category || m.category === category);
  const found = menu.filter(
    (m) =>
      (!subCategory || m.subCategory === String(subCategory)) &&
      (veg !== "1" || m.isVeg !== false) &&
      (featured !== "1" || m.isFeatured) &&
      (available !== "1" || m.isAvailable) &&
      (!words || words.test(m.name) || words.test(m.description || ""))
  );
  const order = SORTS.get(sort) || SORTS.get("featured");
  const limit = Math.min(PAGE_MAX, Math.floor(Number(req.query.limit)) || 0);
  if (limit > 0) {
    const skip = Math.min(1e6, Math.max(0, Math.floor(Number(req.query.skip)) || 0));
    found.sort((a, b) => Boolean(b.isAvailable) - Boolean(a.isAvailable) || order(a, b) || byId(a, b));
    return res.json({
      items: found.slice(skip, skip + limit).map(listed),
      total: found.length,
      subCategories: skip ? undefined : [...new Set(menu.map((m) => m.subCategory))],
    });
  }
  res.json(found.sort((a, b) => order(a, b) || byId(a, b)));
});

// GET /api/admin/menu  (admin) - every item, newest first, with what it costs us
exports.getMenuWithCosts = handle(async (_req, res) => {
  res.json(await Menu.find().select("+costs").sort({ createdAt: -1 }).lean());
});

// GET /api/menu/suggestions?bag=<id>,<id>&gap=  - up to 10 items to add to a bag; `gap` is
// what's missing to the next offer. A signed-in customer's own favourites come first.
exports.getSuggestions = handle(async (req, res) => {
  const items = await suggestions.forBag({ bag: String(req.query.bag || "").split(","), gap: Number(req.query.gap) || 0, user: req.user });
  res.json({ success: true, items });
});

// GET /api/menu/:id  (with up to 4 related items from the same sub-category)
exports.getMenuItem = handle(async (req, res) => {
  if (!isObjectId(req.params.id)) fail(404, "Item not found");
  const menu = await menuCache.all();
  const item = menu.find((m) => String(m._id) === req.params.id.toLowerCase());
  if (!item) fail(404, "Item not found");
  const related = menu.filter((m) => m !== item && m.category === item.category && m.subCategory === item.subCategory && m.isAvailable).slice(0, 4);
  res.json({ success: true, item, related });
});

const FIELDS = [
  "name", "description", "thumbnail", "images", "price", "discount", "category",
  "subCategory", "isAvailable", "isVeg", "isFeatured", "unit", "prepTime", "barcode",
  "sizes", "options",
];

// Sizes and option groups as the editor sends them: existing ones keep their _id,
// so a customer's bag (which refers to them by id) stays valid after an edit.
const keepId = (o) => (o?._id && isObjectId(String(o._id)) ? { _id: String(o._id) } : {});
const cleanSizes = (list) => {
  if (!Array.isArray(list)) fail(400, "Sizes must be a list");
  return list.map((s) => ({ ...keepId(s), name: String(s?.name || "").trim(), price: Number(s?.price) }));
};
const cleanOptions = (list) => {
  if (!Array.isArray(list)) fail(400, "Options must be a list");
  return list.map((g) => {
    if (!Array.isArray(g?.choices)) fail(400, "Each option group needs a list of choices");
    return {
      ...keepId(g),
      name: String(g.name || "").trim(),
      multi: g.multi === true,
      required: g.required === true,
      max: g.multi === true && Number(g.max) > 0 ? Math.floor(Number(g.max)) : undefined,
      choices: g.choices.map((c) => ({ ...keepId(c), name: String(c?.name || "").trim(), price: Number(c?.price) || 0 })),
    };
  });
};

const pick = (body) => {
  const out = {};
  for (const f of FIELDS) if (body[f] !== undefined) out[f] = body[f];
  if (out.price !== undefined) out.price = Number(out.price);
  if (out.discount !== undefined) out.discount = Number(out.discount || 0);
  if (out.prepTime !== undefined) out.prepTime = Number(out.prepTime || 0);
  if (out.images !== undefined && !Array.isArray(out.images)) fail(400, "Images must be a list");
  if (out.sizes !== undefined) out.sizes = cleanSizes(out.sizes);
  if (out.options !== undefined) out.options = cleanOptions(out.options);
  for (const b of ["isAvailable", "isVeg", "isFeatured"]) {
    if (out[b] !== undefined && typeof out[b] !== "boolean") fail(400, `${b} must be true or false`);
  }
  if (out.barcode !== undefined) {
    out.barcode = barcodes.normalize(out.barcode) || undefined;
    if (out.barcode && !barcodes.validCode(out.barcode)) fail(400, "A barcode is 4 to 32 letters or digits");
  }
  return out;
};

// One barcode, one item.
async function checkBarcodeFree(barcode, id) {
  if (!barcode) return;
  const other = await Menu.findOne({ barcode, ...(id ? { _id: { $ne: id } } : {}) }).select("name").lean();
  if (other) fail(409, `That barcode already belongs to "${other.name}"`);
}

// POST /api/menu  (admin or staff). Only an admin may send costs (see costs.apply).
exports.addMenuItem = handle(async (req, res) => {
  const fields = pick(req.body);
  await checkBarcodeFree(fields.barcode);
  const item = new Menu(fields);
  costs.apply(item, req.body, req.user);
  await item.save();
  menuCache.clear();
  barcodes.adoptProductPhoto(item);
  res.status(201).json({ success: true, message: "Item added", item });
});

// PUT /api/menu/:id  (admin or staff) - partial updates are fine, e.g. { isAvailable: false }
exports.updateMenuItem = handle(async (req, res) => {
  if (!isObjectId(req.params.id)) fail(404, "Item not found");
  const item = await Menu.findById(req.params.id).select(req.user.role === "admin" ? "+costs" : "");
  if (!item) fail(404, "Item not found");
  const fields = pick(req.body);
  await checkBarcodeFree(fields.barcode, item._id);
  // An empty barcode clears it (undefined unsets the field, so the unique index skips it).
  if ("barcode" in fields && !fields.barcode) {
    delete fields.barcode;
    item.barcode = undefined;
  }
  Object.assign(item, fields);
  costs.apply(item, req.body, req.user);
  await item.save();
  menuCache.clear();
  barcodes.adoptProductPhoto(item);
  res.json({ success: true, message: "Item updated", item });
});

// DELETE /api/menu/:id  (admin). Past orders keep their own copy of the item.
exports.deleteMenuItem = handle(async (req, res) => {
  if (!isObjectId(req.params.id)) fail(404, "Item not found");
  const item = await Menu.findByIdAndDelete(req.params.id);
  if (!item) fail(404, "Item not found");
  menuCache.clear();
  res.json({ success: true, message: "Item deleted" });
});
