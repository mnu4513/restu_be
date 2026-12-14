const router = require("express").Router();
const c = require("../controllers/addressController");
const { protect } = require("../middleware/authMiddleware");

router.use(protect);
router.get("/", c.getAddresses);
router.post("/", c.addAddress);
router.put("/:id/default", c.setDefaultAddress);
router.put("/:id", c.updateAddress);
router.delete("/:id", c.deleteAddress);

module.exports = router;
