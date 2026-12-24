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
  // The rider couldn't hand it over (refused, not reachable); an admin decides what happens.
  "Failed",
];

// "counter" is a sale made in the store (see COUNTER below).
const PAYMENT_METHODS = ["cod", "online", "counter"];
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
  // Paying online for items worth `from` or more takes `percent` off them, at most ₹`max`.
  // No code needed.
  prepaidOffer: {
    percent: num(process.env.ONLINE_OFFER_PERCENT, 5),
    from: num(process.env.ONLINE_OFFER_FROM, 800),
    max: num(process.env.ONLINE_OFFER_MAX, 100),
  },
  // Packaging/handling, as a percentage of the item subtotal. 0 = no tax line.
  taxPercent: num(process.env.TAX_PERCENT, 0),
};

// One item for ₹1 on bigger orders (services/rupeeDeal.js). Admins choose the items
// and change `from` on their ₹1 items page; this is the amount before that.
const RUPEE_DEAL = { price: 1, from: num(process.env.RUPEE_DEAL_FROM, 400), maxItems: 12 };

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
  // Every `milestoneEvery`-th delivered order whose items total reaches earnAbove
  // gives `milestonePoints` bonus points (counter sales don't count).
  milestoneEvery: num(process.env.MILESTONE_EVERY, 10),
  milestonePoints: num(process.env.MILESTONE_POINTS, 100),
  milestoneValidDays: num(process.env.MILESTONE_VALID_DAYS, 30),
  // Cashback isn't offered any more (PRICING.prepaidOffer replaced it), but orders
  // placed while it was still get theirs on delivery.
  cashback: { validDays: num(process.env.CASHBACK_VALID_DAYS, 15) },
};

// Why the rider couldn't hand an order over.
const FAILED_DELIVERY_REASONS = { refused: "Refused at the door", unreachable: "Customer not reachable", other: "Other" };

// One phone number can belong to at most `accountsPerYear` accounts in any 365
// days (counting numbers changed away from), and an account can change its
// number at most once every `changeEveryDays`.
const PHONE = {
  accountsPerYear: num(process.env.PHONE_ACCOUNTS_PER_YEAR, 2),
  changeEveryDays: num(process.env.PHONE_CHANGE_EVERY_DAYS, 30),
};

// A customer who asks to delete their account can change their mind for this long.
const ACCOUNT_DELETE_DAYS = num(process.env.ACCOUNT_DELETE_DAYS, 7);

const CANCEL_WINDOW_MINUTES = num(process.env.CANCEL_WINDOW_MINUTES, 2);

const ROLES = ["user", "admin", "staff", "delivery"];

// In-store sales billed by staff or an admin.
const COUNTER = {
  paidVia: ["cash", "upi", "card"],
  // Staff may cancel their own bill for this long; after that only an admin can.
  cancelMinutes: num(process.env.COUNTER_CANCEL_MINUTES, 10),
};

// Food items can come in sizes (the size sets the price) and with option groups
// such as extras or spice level (each choice adds its price).
const ITEM_OPTIONS = { maxSizes: 6, maxGroups: 6, maxChoices: 12 };

// Star ratings (no written reviews): a dish shows its average once it has
// minToShow ratings. Customers rate within windowDays of delivery.
const RATINGS = {
  minToShow: num(process.env.RATINGS_MIN_TO_SHOW, 3),
  windowDays: num(process.env.RATINGS_WINDOW_DAYS, 14),
};

// Online ordering opens and closes on its own at these hours (India time); admin
// changes them in Settings, and admin or staff can close early or open late.
const STORE_HOURS = {
  open: process.env.STORE_OPENS || "11:00",
  close: process.env.STORE_CLOSES || "23:00",
  timeZoneOffsetMinutes: 330, // India, no daylight saving
};

module.exports = {
  APP_NAME,
  ITEM_OPTIONS,
  RATINGS,
  STORE_HOURS,
  CATEGORIES,
  ORDER_STATUSES,
  ORDER_TRANSITIONS,
  DELIVERY_STATUSES,
  PAYMENT_METHODS,
  COLLECTED_VIA,
  PRICING,
  RUPEE_DEAL,
  LOYALTY,
  CANCEL_WINDOW_MINUTES,
  ACCOUNT_DELETE_DAYS,
  ROLES,
  COUNTER,
  FAILED_DELIVERY_REASONS,
  PHONE,
  subCategoriesOf: (category) => Object.keys(CATEGORIES[category]?.subCategories || {}),
};
