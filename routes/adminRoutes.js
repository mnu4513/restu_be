const router = require("express").Router();
const c = require("../controllers/adminController");
const cash = require("../controllers/cashController");
const settings = require("../controllers/settingsController");
const barcode = require("../controllers/barcodeController");
const { protect, admin } = require("../middleware/authMiddleware");

router.use(protect, admin);
router.get("/stats", c.getStats);
router.get("/settings", settings.getSettings);
router.put("/settings", settings.updateSettings);
router.get("/barcode/:code", barcode.lookup);
router.post("/barcode", barcode.newStoreCode);
router.get("/users", c.getUsers);
router.put("/users/:id", c.updateUser);
router.get("/users/:id/points", c.getUserPoints);
router.post("/users/:id/points", c.adjustUserPoints);
router.get("/orders", c.getOrders);
router.put("/orders/:id/status", c.updateStatus);
router.put("/orders/:id/assign-delivery", c.assignDelivery);
router.get("/cash", cash.getSummary);
router.get("/cash/:riderId", cash.getRider);
router.post("/cash/:riderId/handover", cash.recordHandover);
router.delete("/cash/handovers/:id", cash.undoHandover);
router.put("/cash/orders/:id/collected-via", cash.setCollectedVia);
router.put("/cash/orders/:id/upi-check", cash.checkUpiPayment);

module.exports = router;
