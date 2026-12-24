// Barcodes on store items: tidying scanned codes, making the store's own codes for
// loose goods, and looking up packaged products in the Open Food Facts databases.
const Setting = require("../models/Setting");
const Menu = require("../models/Menu");
const menuCache = require("./menuCache");

const CODE_RX = /^[0-9A-Za-z.\-/]{4,32}$/;
const LOOKUP_TIMEOUT_MS = 4000;

// EAN/UPC check digit for the digits before it.
function checkDigit(body) {
  let sum = 0;
  const digits = String(body).split("").reverse();
  digits.forEach((d, i) => (sum += Number(d) * (i % 2 === 0 ? 3 : 1)));
  return String((10 - (sum % 10)) % 10);
}

const isGtin = (code) => /^(\d{8}|\d{12}|\d{13}|\d{14})$/.test(code) && checkDigit(code.slice(0, -1)) === code.slice(-1);

// Same product, same code: scanners report a UPC-A as 12 digits or as an EAN-13
// with a leading 0, so keep the 13-digit form.
function normalize(raw) {
  const code = String(raw ?? "").replace(/\s+/g, "").trim();
  if (!code) return "";
  if (/^\d{12}$/.test(code) && isGtin(code)) return `0${code}`;
  return code;
}

const validCode = (code) => CODE_RX.test(code);

// Codes starting with 2 are kept for in-store use (GS1 restricted circulation), so they
// never clash with a manufacturer's barcode. Ours are 21 + a 10-digit number + check digit.
const STORE_PREFIX = "21";
const isStoreCode = (code) => /^\d{13}$/.test(code) && code.startsWith(STORE_PREFIX);

async function nextStoreCode() {
  for (let tries = 0; tries < 20; tries++) {
    const { value } = await Setting.findOneAndUpdate({ key: "barcodeSeq" }, { $inc: { value: 1 } }, { upsert: true, returnDocument: "after" });
    const body = STORE_PREFIX + String(value).padStart(10, "0");
    const code = body + checkDigit(body);
    if (!(await Menu.exists({ barcode: code }))) return code;
  }
  throw new Error("Couldn't find a free store barcode");
}

// The Open Food Facts family: food, cosmetics and other products, one API.
const SOURCES = [
  { host: "https://world.openfoodfacts.org", subCategory: "grocery" },
  { host: "https://world.openbeautyfacts.org", subCategory: "personal_care" },
  { host: "https://world.openproductsfacts.org", subCategory: "other" },
];
const FIELDS = "product_name,product_name_en,brands,quantity,image_front_url,generic_name,generic_name_en";

async function fromSource(src, code) {
  const res = await fetch(`${src.host}/api/v2/product/${code}.json?fields=${FIELDS}`, {
    signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
    headers: { "User-Agent": "restu-store/1.0" },
  });
  if (!res.ok) return null;
  const data = await res.json();
  const p = data.status === 1 || data.product ? data.product : null;
  const name = (p?.product_name_en || p?.product_name || "").trim();
  if (!name) return null;
  // Community data: brands are often typed in lower case ("kissan").
  let brand = (p.brands || "").split(",")[0].trim();
  if (brand === brand.toLowerCase()) brand = brand.replace(/\b\p{L}/gu, (c) => c.toUpperCase());
  const fullName = brand && !name.toLowerCase().includes(brand.toLowerCase()) ? `${brand} ${name}` : name;
  const generic = (p.generic_name_en || p.generic_name || "").trim();
  return {
    name: fullName.slice(0, 100),
    description: (generic && generic.toLowerCase() !== name.toLowerCase() ? `${fullName}: ${generic}` : fullName).slice(0, 1000),
    // "weight: 1.2 kg" -> "1.2 kg"
    unit: (p.quantity || "").replace(/^[a-z ]+:\s*/i, "").trim().slice(0, 40),
    thumbnail: p.image_front_url || "",
    subCategory: src.subCategory,
    source: new URL(src.host).hostname.replace(/^world\./, ""),
  };
}

// -> product details to start a new item with, or null. Never throws.
async function lookupProduct(code) {
  if (!isGtin(code) || isStoreCode(code) || code.startsWith("2")) return null;
  const results = await Promise.allSettled(SOURCES.map((s) => fromSource(s, code)));
  for (const r of results) if (r.status === "fulfilled" && r.value) return r.value;
  return null;
}

// Photos from those databases load slowly (their image server can take 10 s or more),
// so once an item is saved with one, copy it into our Cloudinary account in the
// background and point the item at the copy. If the copy fails, the original link stays.
const PRODUCT_PHOTO_RX = /^https:\/\/(images|static)\.open(food|beauty|products)facts\.org\//;

function adoptProductPhoto(item) {
  const url = item?.thumbnail;
  if (!url || !PRODUCT_PHOTO_RX.test(url)) return;
  const { copyRemote } = require("./cloudinary");
  copyRemote(url, 90000)
    .then((copy) => Menu.updateOne({ _id: item._id, thumbnail: url }, { $set: { thumbnail: copy } }))
    .then(() => menuCache.clear())
    .catch((err) => console.warn(`[barcode] kept the product photo link for ${item._id}: ${err.message}`));
}

module.exports = { adoptProductPhoto, normalize, validCode, isGtin, isStoreCode, checkDigit, nextStoreCode, lookupProduct };
