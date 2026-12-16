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
// How a cash-on-delivery customer paid at the door. Cash stays with the rider until
// handed over; UPI goes straight to the restaurant's account.
const COLLECTED_VIA = ["cash", "upi"];

const PRICING = {
  // Delivery fee by items total and road distance from the store (see services/delivery.js):
  //   below smallOrderBelow:  smallOrderFee at any distance
  //   within freeWithinKm:    free
  //   farther, from bigOrderFrom: bigOrderFarFee flat
  //   farther, otherwise:     perExtraKm for each started km past freeWithinKm
  // No delivery past maxKm.
  delivery: {
    freeWithinKm: num(process.env.DELIVERY_FREE_KM, 5),
    maxKm: num(process.env.DELIVERY_MAX_KM, 10),
    perExtraKm: num(process.env.DELIVERY_PER_EXTRA_KM, 10),
    smallOrderBelow: num(process.env.SMALL_ORDER_BELOW, 199),
    smallOrderFee: num(process.env.SMALL_ORDER_FEE, 25),
    bigOrderFrom: num(process.env.BIG_ORDER_FROM, 299),
    bigOrderFarFee: num(process.env.BIG_ORDER_FAR_FEE, 15),
  },
  minOrder: num(process.env.MIN_ORDER, 99),
  // Packaging/handling, as a percentage of the item subtotal. 0 = no tax line.
  taxPercent: num(process.env.TAX_PERCENT, 0),
};

// Loyalty points: 1 point = ₹1.
const LOYALTY = {
  // Orders whose items total at least this much earn points.
  earnAbove: num(process.env.POINTS_EARN_ABOVE, 299),
  earnPercent: { food: num(process.env.POINTS_FOOD_PERCENT, 5), store: num(process.env.POINTS_STORE_PERCENT, 3) },
  earnValidDays: num(process.env.POINTS_VALID_DAYS, 15),
  welcomeBonus: num(process.env.POINTS_WELCOME_BONUS, 30),
  welcomeValidDays: num(process.env.POINTS_WELCOME_VALID_DAYS, 7),
  // Points can pay for at most this share of the items total.
  maxRedeemPercent: num(process.env.POINTS_MAX_REDEEM_PERCENT, 50),
  // Points given back after a cancelled order stay valid at least this long.
  restoreMinDays: 3,
};

const CANCEL_WINDOW_MINUTES = num(process.env.CANCEL_WINDOW_MINUTES, 2);

module.exports = {
  APP_NAME,
  CATEGORIES,
  ORDER_STATUSES,
  ORDER_TRANSITIONS,
  DELIVERY_STATUSES,
  PAYMENT_METHODS,
  COLLECTED_VIA,
  PRICING,
  LOYALTY,
  CANCEL_WINDOW_MINUTES,
  subCategoriesOf: (category) => Object.keys(CATEGORIES[category]?.subCategories || {}),
};
