const router = require("express").Router();
const c = require("../controllers/orderController");
const { protect, optionalAuth, customer } = require("../middleware/authMiddleware");

router.post("/quote", optionalAuth, c.quote);
router.post("/", protect, customer, c.placeCodOrder);
router.get("/my", protect, c.getMyOrders);
router.get("/:id", protect, c.getMyOrder);
router.get("/:id/invoice", protect, c.getInvoice);
router.put("/:id/cancel", protect, c.cancelOrder);
router.put("/:id/ratings", protect, customer, c.rateOrder);

module.exports = router;
