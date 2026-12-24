const router = require("express").Router();
const c = require("../controllers/menuController");
const { protect, optionalAuth, admin, team } = require("../middleware/authMiddleware");

router.get("/", c.getMenu);
router.get("/suggestions", optionalAuth, c.getSuggestions);
router.get("/:id", c.getMenuItem);
// Staff add and edit products (prices too); only an admin deletes them.
router.post("/", protect, team, c.addMenuItem);
router.put("/:id", protect, team, c.updateMenuItem);
router.delete("/:id", protect, admin, c.deleteMenuItem);

module.exports = router;
