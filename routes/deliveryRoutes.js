const router = require("express").Router();
const c = require("../controllers/deliveryController");
const { protect, delivery } = require("../middleware/authMiddleware");

router.use(protect, delivery);
router.get("/dashboard", c.getDashboard);
router.put("/location", c.updateLocation);
router.get("/orders", c.getOrders);
router.get("/orders/:id", c.getOrder);
router.put("/orders/:id/accept", c.accept);
router.put("/orders/:id/reject", c.reject);
router.put("/orders/:id/status", c.updateStatus);
router.put("/orders/:id/failed", c.reportFailed);
router.post("/orders/:id/upi", c.requestUpi);
router.get("/orders/:id/upi", c.checkUpi);

module.exports = router;
