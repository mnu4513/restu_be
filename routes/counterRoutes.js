const router = require("express").Router();
const c = require("../controllers/counterController");
const { protect, team } = require("../middleware/authMiddleware");

// In-store billing, for admins and staff.
router.use(protect, team);
router.get("/customer", c.findCustomer);
router.post("/quote", c.quote);
router.get("/bills", c.getBills);
router.post("/bills", c.createBill);
router.put("/bills/:id/cancel", c.cancelBill);

module.exports = router;
