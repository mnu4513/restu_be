const mongoose = require("mongoose");
const { CATEGORIES, subCategoriesOf } = require("../config/constants");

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
});

menuSchema.pre("save", function () {
  this.finalPrice = Math.round(this.price * (100 - (this.discount || 0))) / 100;
});

module.exports = mongoose.model("Menu", menuSchema);
