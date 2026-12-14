const Menu = require("../models/Menu");
const { handle, fail, escapeRegex, isObjectId } = require("../utils/http");
const { CATEGORIES } = require("../config/constants");

const SORTS = {
  featured: { isFeatured: -1, createdAt: -1 },
  newest: { createdAt: -1 },
  price_asc: { finalPrice: 1 },
  price_desc: { finalPrice: -1 },
  name: { name: 1 },
};

// GET /api/menu?category=&subCategory=&q=&veg=1&featured=1&available=1&sort=
exports.getMenu = handle(async (req, res) => {
  const { category, subCategory, q, veg, featured, available, sort } = req.query;
  const filter = {};
  if (category) {
    if (!CATEGORIES[category]) fail(400, "Unknown category");
    filter.category = category;
  }
  if (subCategory) filter.subCategory = String(subCategory);
  if (veg === "1") filter.isVeg = { $ne: false };
  if (featured === "1") filter.isFeatured = true;
  if (available === "1") filter.isAvailable = true;
  if (q) {
    const rx = new RegExp(escapeRegex(String(q).trim().slice(0, 60)), "i");
    filter.$or = [{ name: rx }, { description: rx }];
  }
  const items = await Menu.find(filter).sort(SORTS[sort] || SORTS.featured).lean();
  res.json(items);
});

// GET /api/menu/:id  (with up to 4 related items from the same sub-category)
exports.getMenuItem = handle(async (req, res) => {
  if (!isObjectId(req.params.id)) fail(404, "Item not found");
  const item = await Menu.findById(req.params.id).lean();
  if (!item) fail(404, "Item not found");
  const related = await Menu.find({
    _id: { $ne: item._id },
    category: item.category,
    subCategory: item.subCategory,
    isAvailable: true,
  })
    .limit(4)
    .lean();
  res.json({ success: true, item, related });
});

const FIELDS = [
  "name", "description", "thumbnail", "images", "price", "discount", "category",
  "subCategory", "isAvailable", "isVeg", "isFeatured", "unit", "prepTime",
];

const pick = (body) => {
  const out = {};
  for (const f of FIELDS) if (body[f] !== undefined) out[f] = body[f];
  if (out.price !== undefined) out.price = Number(out.price);
  if (out.discount !== undefined) out.discount = Number(out.discount || 0);
  if (out.prepTime !== undefined) out.prepTime = Number(out.prepTime || 0);
  if (out.images !== undefined && !Array.isArray(out.images)) fail(400, "Images must be a list");
  for (const b of ["isAvailable", "isVeg", "isFeatured"]) {
    if (out[b] !== undefined && typeof out[b] !== "boolean") fail(400, `${b} must be true or false`);
  }
  return out;
};

// POST /api/menu  (admin)
exports.addMenuItem = handle(async (req, res) => {
  const item = await Menu.create(pick(req.body));
  res.status(201).json({ success: true, message: "Item added", item });
});

// PUT /api/menu/:id  (admin) - partial updates are fine, e.g. { isAvailable: false }
exports.updateMenuItem = handle(async (req, res) => {
  if (!isObjectId(req.params.id)) fail(404, "Item not found");
  const item = await Menu.findById(req.params.id);
  if (!item) fail(404, "Item not found");
  Object.assign(item, pick(req.body));
  await item.save();
  res.json({ success: true, message: "Item updated", item });
});

// DELETE /api/menu/:id  (admin). Past orders keep their own copy of the item.
exports.deleteMenuItem = handle(async (req, res) => {
  if (!isObjectId(req.params.id)) fail(404, "Item not found");
  const item = await Menu.findByIdAndDelete(req.params.id);
  if (!item) fail(404, "Item not found");
  res.json({ success: true, message: "Item deleted" });
});
