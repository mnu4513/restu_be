const router = require("express").Router();
const { protect, customer } = require("../middleware/authMiddleware");
const { handle } = require("../utils/http");
const loyalty = require("../services/loyalty");

// GET /api/rewards -> balance, what expires soon, history and the rules
router.get("/", protect, customer, handle(async (req, res) => {
  res.json({ success: true, ...(await loyalty.summary(req.user._id)) });
}));

module.exports = router;
