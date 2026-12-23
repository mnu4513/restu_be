const mongoose = require("mongoose");
const { CATEGORIES, subCategoriesOf, ITEM_OPTIONS } = require("../config/constants");

const name = (max) => ({ type: String, required: true, trim: true, minlength: 1, maxlength: max });
// A size sets the dish's price (before its discount): Half 180, Full 320.
const sizeSchema = new mongoose.Schema({ name: name(30), price: { type: Number, required: true, min: 1, max: 100000 } });
// A choice adds its price (0 for free choices such as "Medium spicy").
const choiceSchema = new mongoose.Schema({ name: name(40), price: { type: Number, default: 0, min: 0, max: 10000 } });
// multi: pick several (extras, up to `max`); otherwise pick one. required: at least one.
const groupSchema = new mongoose.Schema({
  name: name(40),
  multi: { type: Boolean, default: false },
  required: { type: Boolean, default: false },
  max: { type: Number, min: 1, max: ITEM_OPTIONS.maxChoices },
  choices: { type: [choiceSchema], default: [] },
});

const menuSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, "Name is required"],
      trim: true,
      minlength: [2, "Name must be at least 2 characters"],
      maxlength: [100, "Name must be less than 100 characters"],
    },
    description: {
      type: String,
      required: [true, "Description is required"],
      trim: true,
      minlength: [5, "Description must be at least 5 characters"],
      maxlength: [1000, "Description must be less than 1000 characters"],
    },
    thumbnail: { type: String, required: [true, "A main image is required"], trim: true },
    images: [{ type: String, trim: true }],
    price: { type: Number, required: [true, "Price is required"], min: [1, "Price must be at least 1"] },
    discount: {
      type: Number,
      default: 0,
      min: [0, "Discount cannot be negative"],
      max: [90, "Discount cannot exceed 90%"],
    },
    finalPrice: { type: Number, default: 0 },
    category: {
      type: String,
      required: [true, "Category is required"],
      enum: { values: Object.keys(CATEGORIES), message: "Category must be food or store" },
      lowercase: true,
      trim: true,
      index: true,
    },
    subCategory: { type: String, required: [true, "Sub-category is required"], lowercase: true, trim: true },
    // Food only: vegetarian marker shown on the menu.
    isVeg: { type: Boolean, default: true },
    // Shown in "Signature" / "Featured" rails on the home page.
    isFeatured: { type: Boolean, default: false, index: true },
    isAvailable: { type: Boolean, default: true },
    // Store only: pack size or unit, e.g. "1 kg", "500 ml".
    unit: { type: String, trim: true, maxlength: 40, default: "" },
    // Printed barcode (EAN/UPC from the maker, or the store's own 21… code). Unique when set.
    barcode: { type: String, trim: true, maxlength: 32 },
    // Kitchen only: approximate preparation time in minutes.
    prepTime: { type: Number, min: 0, max: 240, default: 0 },
    // Food only (see ITEM_OPTIONS). With sizes, `price` is the smallest size's price.
    sizes: { type: [sizeSchema], default: [] },
    options: { type: [groupSchema], default: [] },
    // Star ratings from delivered orders: average = sum / count.
    rating: { sum: { type: Number, default: 0 }, count: { type: Number, default: 0 } },
    // What it costs us, by size id (or "item" without sizes). Admins only: services/costs.js.
    costs: { type: Map, of: Number, select: false },
  },
  { timestamps: true }
);

menuSchema.index({ name: "text", description: "text" });
menuSchema.index({ barcode: 1 }, { unique: true, partialFilterExpression: { barcode: { $type: "string" } } });

menuSchema.pre("validate", function () {
  if (this.category && !subCategoriesOf(this.category).includes(this.subCategory)) {
    this.invalidate("subCategory", `'${this.subCategory}' is not a sub-category of ${this.category}`);
  }
  this.images = (this.images || []).filter(Boolean).slice(0, 6);
  if (this.category !== "food") {
    this.sizes = [];
    this.options = [];
  }
  if (this.sizes.length > ITEM_OPTIONS.maxSizes) this.invalidate("sizes", `At most ${ITEM_OPTIONS.maxSizes} sizes`);
  if (new Set(this.sizes.map((s) => s.name.toLowerCase())).size !== this.sizes.length) this.invalidate("sizes", "Two sizes have the same name");
  if (this.sizes.length) this.price = Math.min(...this.sizes.map((s) => s.price));
  if (this.options.length > ITEM_OPTIONS.maxGroups) this.invalidate("options", `At most ${ITEM_OPTIONS.maxGroups} option groups`);
  this.options.forEach((g, i) => {
    if (!g.choices.length) this.invalidate(`options.${i}`, `"${g.name}" needs at least one choice`);
    if (g.choices.length > ITEM_OPTIONS.maxChoices) this.invalidate(`options.${i}`, `"${g.name}" has more than ${ITEM_OPTIONS.maxChoices} choices`);
    if (!g.multi) g.max = 1;
    else if (g.max && g.max > g.choices.length) g.max = g.choices.length;
  });
});

menuSchema.pre("save", function () {
  this.finalPrice = Math.round(this.price * (100 - (this.discount || 0))) / 100;
});

module.exports = mongoose.model("Menu", menuSchema);
