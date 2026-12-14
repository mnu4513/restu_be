// Shared business rules. Anything the storefront needs is also served by GET /api/meta.

const num = (value, fallback) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
};

const APP_NAME = process.env.APP_NAME || "Restu";

const CATEGORIES = {
  food: {
    label: "Kitchen",
    subCategories: {
      starter: "Starters",
      main: "Mains",
      snack: "Snacks",
      dessert: "Desserts",
      sweet: "Sweets",
      beverage: "Beverages",
      other: "Other",
    },
  },
  store: {
    label: "Pantry & Store",
    subCategories: {
      grocery: "Grocery",
      household: "Household",
      personal_care: "Personal Care",
      grooming: "Grooming",
      stationery: "Stationery",
      toy: "Toys",
      clothing: "Clothing",
      footwear: "Footwear",
      electronics: "Electronics",
      other: "Other",
    },
  },
};

const ORDER_STATUSES = [
  "Pending",
  "Accepted",
  "Preparing",
  "Out for Delivery",
  "Delivered",
  "Cancelled",
];

// Which order statuses an admin may move an order to, from each status.
const ORDER_TRANSITIONS = {
  Pending: ["Accepted", "Cancelled"],
  Accepted: ["Preparing", "Cancelled"],
  Preparing: ["Out for Delivery", "Cancelled"],
  "Out for Delivery": ["Delivered"],
  Delivered: [],
  Cancelled: [],
};

const DELIVERY_STATUSES = [
  "Unassigned",
  "Assigned",
  "Accepted",
  "Rejected",
  "Picked Up",
  "Out for Delivery",
  "Delivered",
];

const PAYMENT_METHODS = ["cod", "online"];

const PRICING = {
  deliveryFee: num(process.env.DELIVERY_FEE, 40),
  freeDeliveryAbove: num(process.env.FREE_DELIVERY_ABOVE, 499),
  minOrder: num(process.env.MIN_ORDER, 99),
  // Packaging/handling, as a percentage of the item subtotal.
  taxPercent: num(process.env.TAX_PERCENT, 5),
};

const CANCEL_WINDOW_MINUTES = num(process.env.CANCEL_WINDOW_MINUTES, 2);

module.exports = {
  APP_NAME,
  CATEGORIES,
  ORDER_STATUSES,
  ORDER_TRANSITIONS,
  DELIVERY_STATUSES,
  PAYMENT_METHODS,
  PRICING,
  CANCEL_WINDOW_MINUTES,
  subCategoriesOf: (category) => Object.keys(CATEGORIES[category]?.subCategories || {}),
};
