const router = require("express").Router();
const c = require("../controllers/adminController");
const { protect, admin } = require("../middleware/authMiddleware");

router.use(protect, admin);
router.get("/stats", c.getStats);
router.get("/users", c.getUsers);
router.put("/users/:id", c.updateUser);
router.get("/orders", c.getOrders);
router.put("/orders/:id/status", c.updateStatus);
router.put("/orders/:id/assign-delivery", c.assignDelivery);

module.exports = router;
