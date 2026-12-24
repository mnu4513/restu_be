const router = require("express").Router();
const rateLimit = require("express-rate-limit");
const c = require("../controllers/authController");
const { protect, customer } = require("../middleware/authMiddleware");

const strict = rateLimit({ windowMs: 15 * 60 * 1000, limit: 20, standardHeaders: true, legacyHeaders: false, message: { success: false, message: "Too many attempts. Please try again in a few minutes" } });

router.post("/send-otp", strict, c.sendOtp);
router.post("/verify-otp", strict, c.verifyOtp);
router.post("/register", strict, c.register);
router.post("/login", strict, c.login);
router.post("/forgot-password", strict, c.forgotPassword);
router.post("/reset-password", strict, c.resetPassword);
router.get("/profile", protect, c.getProfile);
router.put("/profile", protect, c.updateProfile);
router.put("/password", protect, strict, c.changePassword);
router.post("/delete-account", protect, customer, strict, c.deleteAccount);
router.post("/keep-account", protect, c.keepAccount);

module.exports = router;
