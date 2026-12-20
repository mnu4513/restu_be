const router = require("express").Router();
const c = require("../controllers/storeController");
const { protect, optionalAuth, team } = require("../middleware/authMiddleware");

router.get("/status", optionalAuth, c.getStatus);
router.put("/override", protect, team, c.setOverride);

module.exports = router;
