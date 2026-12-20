const router = require("express").Router();
const multer = require("multer");
const { protect, team } = require("../middleware/authMiddleware");
const { handle, fail } = require("../utils/http");
const { uploadBuffer } = require("../services/cloudinary");

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) =>
    /^image\/(jpeg|png|webp|avif|gif)$/.test(file.mimetype)
      ? cb(null, true)
      : cb(Object.assign(new Error("Please upload a JPG, PNG, WebP, AVIF or GIF image"), { status: 400 })),
});

// POST /api/image/upload  (admin or staff) -> { url }
router.post(["/upload", "/upload/image"], protect, team, upload.single("image"), handle(async (req, res) => {
  if (!req.file) fail(400, "Please choose an image");
  const result = await uploadBuffer(req.file.buffer);
  res.status(201).json({ success: true, url: result.secure_url, publicId: result.public_id, width: result.width, height: result.height });
}));

module.exports = router;
