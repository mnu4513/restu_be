// The Cloudinary account that hosts item photos.
const cloudinary = require("cloudinary").v2;

cloudinary.config({
  cloud_name: process.env.CLOUD_NAME,
  api_key: process.env.API_KEY,
  api_secret: process.env.API_SECRET,
});

const FOLDER = process.env.CLOUDINARY_FOLDER || "restu";

const uploadBuffer = (buffer) =>
  new Promise((resolve, reject) => {
    cloudinary.uploader
      .upload_stream({ resource_type: "image", folder: FOLDER }, (err, result) => (err ? reject(err) : resolve(result)))
      .end(buffer);
  });

// Copies an image from another site into our account (Cloudinary fetches it) -> secure URL.
const copyRemote = (url, timeoutMs = 12000) =>
  Promise.race([
    cloudinary.uploader.upload(url, { resource_type: "image", folder: FOLDER }).then((r) => r.secure_url),
    new Promise((_, reject) => setTimeout(() => reject(new Error("image copy timed out")), timeoutMs)),
  ]);

module.exports = { cloudinary, uploadBuffer, copyRemote };
