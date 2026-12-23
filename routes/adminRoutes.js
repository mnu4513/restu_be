const router = require("express").Router();
const c = require("../controllers/adminController");
const cash = require("../controllers/cashController");
const settings = require("../controllers/settingsController");
const barcode = require("../controllers/barcodeController");
const coupons = require("../controllers/couponController");
const reports = require("../controllers/reportController");
const menu = require("../controllers/menuController");
const { protect, admin, team } = require("../middleware/authMiddleware");

router.use(protect);

// Admins and staff: barcodes, and a view of online orders and riders.
router.get("/barcode/:code", team, barcode.lookup);
router.post("/barcode", team, barcode.newStoreCode);
router.get("/orders", team, c.getOrders);
router.get("/riders", team, c.getRiders);

// Admins only from here on.
router.use(admin);
router.get("/stats", c.getStats);
router.get("/menu", menu.getMenuWithCosts);
router.get("/settings", settings.getSettings);
router.put("/settings", settings.updateSettings);
router.get("/users", c.getUsers);
router.put("/users/:id", c.updateUser);
router.get("/users/:id/points", c.getUserPoints);
router.post("/users/:id/points", c.adjustUserPoints);
router.put("/orders/:id/status", c.updateStatus);
router.put("/orders/:id/assign-delivery", c.assignDelivery);
router.put("/orders/:id/failed-delivery", c.failedDelivery);
router.put("/users/:id/cod", c.allowCod);
router.post("/users/:id/dues/waive", c.waiveDues);
router.get("/cash", cash.getSummary);
router.get("/cash/:riderId", cash.getRider);
router.post("/cash/:riderId/handover", cash.recordHandover);
router.delete("/cash/handovers/:id", cash.undoHandover);
router.put("/cash/orders/:id/collected-via", cash.setCollectedVia);
router.put("/cash/orders/:id/upi-check", cash.checkUpiPayment);
router.get("/coupons", coupons.list);
router.post("/coupons", coupons.create);
router.put("/coupons/:id", coupons.update);
router.delete("/coupons/:id", coupons.remove);
router.get("/reports/sales", reports.sales);
router.get("/reports/profit", reports.profit);
router.get("/reports/orders.csv", reports.ordersCsv);

module.exports = router;
