const router = require("express").Router();
const multer = require("multer");
const cloudinary = require("cloudinary").v2;
const { protect, admin } = require("../middleware/authMiddleware");
const { handle, fail } = require("../utils/http");

cloudinary.config({
  cloud_name: process.env.CLOUD_NAME,
  api_key: process.env.API_KEY,
  api_secret: process.env.API_SECRET,
});

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) =>
    /^image\/(jpeg|png|webp|avif|gif)$/.test(file.mimetype)
      ? cb(null, true)
      : cb(Object.assign(new Error("Please upload a JPG, PNG, WebP, AVIF or GIF image"), { status: 400 })),
});

const uploadBuffer = (buffer) =>
  new Promise((resolve, reject) => {
    cloudinary.uploader
      .upload_stream(
        { resource_type: "image", folder: process.env.CLOUDINARY_FOLDER || "restu" },
        (err, result) => (err ? reject(err) : resolve(result))
      )
      .end(buffer);
  });

// POST /api/image/upload  (admin) -> { url }
router.post(["/upload", "/upload/image"], protect, admin, upload.single("image"), handle(async (req, res) => {
  if (!req.file) fail(400, "Please choose an image");
  const result = await uploadBuffer(req.file.buffer);
  res.status(201).json({ success: true, url: result.secure_url, publicId: result.public_id, width: result.width, height: result.height });
}));

module.exports = router;
