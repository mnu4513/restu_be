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
| `GET /api/menu?…&limit=24&skip=0` | one page of it: `{ items, total }` |
| `GET /api/menu/suggestions?bag=&gap=` | up to 10 items to add to a bag |
| `POST /api/auth/send-otp` → `verify-otp` → `register` · `login` · `forgot-password` · `reset-password` | accounts |
| `POST /api/auth/delete-account` · `keep-account` | delete a customer account in 7 days, or change your mind |
| `POST /api/order/quote` · `POST /api/order` (cash) · `GET /api/order/my` · `GET /api/order/:id/invoice` | orders |
| `POST /api/payment/create-order` → `POST /api/payment/verify` | Razorpay; the amount is always priced on the server |
| `/api/admin/stats`, `/orders`, `/orders/:id/status`, `/orders/:id/assign-delivery`, `/users` | admin |
| `GET /api/admin/reports/profit?by=day\|week\|month` · `GET /api/admin/menu` | sales, cost and profit; every item with its cost (admins only) |
| `/api/delivery/dashboard`, `/orders`, `/orders/:id/accept`, `reject`, `status` | riders |
| `GET /api/rewards` | the customer's points balance, next expiry and history |
| `GET/POST /api/admin/users/:id/points` | admin view / adjust a customer's points |

Order status moves Pending → Accepted → Preparing → Out for Delivery → Delivered (or Cancelled); invalid jumps are refused.
Socket.IO connections authenticate with the JWT (`auth: { token }`) and receive `orderCreated`, `orderUpdated` and `orderRemoved`.

## Loyalty points

1 point = ₹1. Orders whose items total ₹299+ earn 5% of the food and 3% of the store value, credited on delivery and valid 15 days. New accounts get 30 points valid 7 days. Points can pay up to 50% of the items; points spent on a cancelled order are returned. Every rule is an env setting (`POINTS_*`, see `.env.example`). Points live in a ledger (`models/Points.js`, logic in `services/loyalty.js`); spending is atomic, so a balance can't be used twice.

## Offers

- **Pay-online offer**: paying online for items worth ₹800+ takes 5% off them, at most ₹100, with no code (`ONLINE_OFFER_*`). It replaced a cashback offer; orders placed while that ran still get theirs on delivery.
- **₹1 item**: with items worth ₹400+, a customer can add one item from a list for ₹1. The admin picks the list and the amount under Admin → ₹1 items; there is no offer until then (`services/rupeeDeal.js`).
- **Suggestions** in the bag and at checkout (`services/suggestions.js`) put items that reach the next offer first, then what the customer buys often, what others buy with the bag, and best sellers.
- **Coupons** don't stack: an order gets its coupon or the pay-online offer, whichever saves more, and an order that uses a coupon gets no ₹1 item.

## Costs and profit

An admin can enter what each item (or each size) costs. Costs are kept apart, in `Menu.costs` and `Order.costs`, and left out of every query that doesn't ask for them, so customers, staff and riders never receive them; keep it that way (`services/costs.js`). An order saves the costs of its items when it's placed, so a later change doesn't rewrite past profit; items sold before their cost was entered use the one they have now. Profit is the money received minus the cost of the items, for delivered orders and counter sales. What customers pay with points or cashback isn't money received.

## Deleting accounts

Customers can delete their own account (`services/accounts.js`). It goes `ACCOUNT_DELETE_DAYS` (7) after they ask, checked when the server starts and every hour; an account with an order on its way waits a day at a time. The account, addresses and points are removed. Orders stay for the sales figures without the name, contact details, street address or note. The mobile number is remembered for a year (`PhoneUse.expiresAt`, removed by MongoDB itself), so signing up again doesn't clear dues or a cash-on-delivery block, or give a second welcome bonus.

## Notes on existing data

- Passwords are now hashed with bcrypt. Accounts that still have a plain-text password can sign in once and are converted automatically.
- New orders store a copy of each item's name, price and photo, so history survives menu edits. Older orders fall back to the linked menu item.
