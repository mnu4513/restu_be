# Restu API (Express + MongoDB)

## Run it

```bash
npm install
cp .env.example .env    # fill in MONGO_URI, JWT_SECRET and the service keys
npm run seed            # optional: sample menu + test accounts (local databases only)
npm run dev             # http://localhost:5000
```

Seeded test accounts (password `password`): `admin@mail.com` (admin), `rider@mail.com` (rider), `guest@mail.com` (customer).

Set `EMAIL_DISABLED=true` in development to log emails instead of sending them; sign-up codes are then printed in the server log.

## Main endpoints

| | |
|---|---|
| `GET /api/meta` | categories, delivery fee, free-delivery threshold, tax, cancel window |
| `GET /api/menu?category=&q=&featured=1` · `GET /api/menu/:id` | public catalogue |
| `POST /api/auth/send-otp` → `verify-otp` → `register` · `login` · `forgot-password` · `reset-password` | accounts |
| `POST /api/order/quote` · `POST /api/order` (cash) · `GET /api/order/my` · `GET /api/order/:id/invoice` | orders |
| `POST /api/payment/create-order` → `POST /api/payment/verify` | Razorpay; the amount is always priced on the server |
| `/api/admin/stats`, `/orders`, `/orders/:id/status`, `/orders/:id/assign-delivery`, `/users` | admin |
| `/api/delivery/dashboard`, `/orders`, `/orders/:id/accept`, `reject`, `status` | riders |
| `GET /api/rewards` | the customer's points balance, next expiry and history |
| `GET/POST /api/admin/users/:id/points` | admin view / adjust a customer's points |

Order status moves Pending → Accepted → Preparing → Out for Delivery → Delivered (or Cancelled); invalid jumps are refused.
Socket.IO connections authenticate with the JWT (`auth: { token }`) and receive `orderCreated`, `orderUpdated` and `orderRemoved`.

## Loyalty points

1 point = ₹1. Orders whose items total ₹299+ earn 5% of the food and 3% of the store value, credited on delivery and valid 15 days. New accounts get 30 points valid 7 days. Points can pay up to 50% of the items; points spent on a cancelled order are returned. Every rule is an env setting (`POINTS_*`, see `.env.example`). Points live in a ledger (`models/Points.js`, logic in `services/loyalty.js`); spending is atomic, so a balance can't be used twice.

## Offers

- **Cashback**: paying online for items worth ₹800+ gives 5% back as points on delivery, valid 15 days, on top of the points the order earns (`CASHBACK_*`).
- **₹1 item**: with items worth ₹400+, a customer can add one item from a list for ₹1. The admin picks the list and the amount under Admin → ₹1 items; there is no offer until then (`services/rupeeDeal.js`).
- **Coupons** replace both: an order with a coupon gets no cashback and no ₹1 item.

## Notes on existing data

- Passwords are now hashed with bcrypt. Accounts that still have a plain-text password can sign in once and are converted automatically.
- New orders store a copy of each item's name, price and photo, so history survives menu edits. Older orders fall back to the linked menu item.
