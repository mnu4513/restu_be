const router = require("express").Router();
const c = require("../controllers/menuController");
const { protect, admin } = require("../middleware/authMiddleware");

router.get("/", c.getMenu);
router.get("/:id", c.getMenuItem);
router.post("/", protect, admin, c.addMenuItem);
router.put("/:id", protect, admin, c.updateMenuItem);
router.delete("/:id", protect, admin, c.deleteMenuItem);

module.exports = router;
