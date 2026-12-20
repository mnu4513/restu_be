const Menu = require("../models/Menu");
const { handle, fail } = require("../utils/http");
const barcodes = require("../services/barcode");

// GET /api/admin/barcode/:code  (admin or staff)
// -> { code, item } when an item has this barcode, otherwise { code, item: null, product }
//    where product is what Open Food Facts knows about it (or null).
exports.lookup = handle(async (req, res) => {
  const code = barcodes.normalize(req.params.code);
  if (!barcodes.validCode(code)) fail(400, "That doesn't look like a barcode");
  const item = await Menu.findOne({ barcode: code }).lean();
  if (item) return res.json({ success: true, code, item });
  const product = await barcodes.lookupProduct(code);
  res.json({ success: true, code, item: null, product, storeCode: barcodes.isStoreCode(code) });
});

// POST /api/admin/barcode  (admin or staff) -> { code }: a new, unused store barcode for loose goods.
exports.newStoreCode = handle(async (_req, res) => {
  res.status(201).json({ success: true, code: await barcodes.nextStoreCode() });
});
