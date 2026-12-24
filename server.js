require("dotenv").config();
const http = require("http");
const express = require("express");
const cors = require("cors");
const morgan = require("morgan");
const connectDB = require("./config/db");
const { initSocket } = require("./socket");
const { errorHandler, handle } = require("./utils/http");
const rupeeDeal = require("./services/rupeeDeal");
const menuCache = require("./services/menuCache");
const accounts = require("./services/accounts");
const { APP_NAME, CATEGORIES, PRICING, LOYALTY, CANCEL_WINDOW_MINUTES, ACCOUNT_DELETE_DAYS, COUNTER, RATINGS, ITEM_OPTIONS } = require("./config/constants");

for (const key of ["MONGO_URI", "JWT_SECRET"]) {
  if (!process.env[key]) {
    console.error(`Missing ${key} in the environment`);
    process.exit(1);
  }
}

// CLIENT_URL may list several origins, comma separated. Unset allows any origin.
const origins = (process.env.CLIENT_URL || "").split(",").map((s) => s.trim()).filter(Boolean);
const corsOrigin = origins.length ? origins : "*";

const app = express();
app.set("trust proxy", 1);
app.disable("x-powered-by");
// maxAge: browsers ask once, not before every signed-in request.
app.use(cors({ origin: corsOrigin, maxAge: 7200 }));
// The API only returns JSON and PDFs; nothing of it should be sniffed or framed.
app.use((_req, res, next) => {
  res.set({
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Cross-Origin-Resource-Policy": "cross-origin",
  });
  next();
});
app.use(express.json({ limit: "200kb" }));
app.use(morgan(process.env.NODE_ENV === "production" ? "tiny" : "dev"));

app.get("/", (_req, res) => res.send(`${APP_NAME} API is running`));
app.get("/api/health", (_req, res) => res.json({ ok: true }));
app.get("/api/meta", handle(async (_req, res) => {
  // The storefront can do without the ₹1 item, but not without the rest.
  const deal = await rupeeDeal.offer().catch(() => null);
  res.json({ appName: APP_NAME, categories: CATEGORIES, pricing: PRICING, loyalty: LOYALTY, cancelWindowMinutes: CANCEL_WINDOW_MINUTES, accountDeleteDays: ACCOUNT_DELETE_DAYS, counter: COUNTER, ratings: RATINGS, itemOptions: ITEM_OPTIONS, deal });
}));

app.use("/api/auth", require("./routes/authRoutes"));
app.use("/api/menu", require("./routes/menuRoutes"));
app.use("/api/order", require("./routes/orderRoutes"));
app.use("/api/addresses", require("./routes/addressRoutes"));
app.use("/api/admin", require("./routes/adminRoutes"));
app.use("/api/counter", require("./routes/counterRoutes"));
app.use("/api/delivery", require("./routes/deliveryRoutes"));
app.use("/api/payment", require("./routes/paymentRoutes"));
app.use("/api/image", require("./routes/imageRoutes"));
app.use("/api/rewards", require("./routes/rewardsRoutes"));
app.use("/api/store", require("./routes/storeRoutes"));

app.use((req, res) => res.status(404).json({ success: false, message: `No route for ${req.method} ${req.path}` }));
app.use(errorHandler);

const server = http.createServer(app);
initSocket(server, corsOrigin);

const PORT = Number(process.env.PORT) || 5000;
connectDB().then(() => {
  menuCache.all().catch(() => {}); // ready before the first visitor
  accounts.deleteDue();
  setInterval(accounts.deleteDue, 60 * 60 * 1000).unref();
  server.listen(PORT, () => console.log(`🚀 ${APP_NAME} API on port ${PORT}`));
});
