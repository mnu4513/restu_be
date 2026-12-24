// Customers deleting their own account. It goes ACCOUNT_DELETE_DAYS after they ask;
// until then it works as usual and they can choose to keep it.
const User = require("../models/User");
const Order = require("../models/Order");
const Address = require("../models/Address");
const Points = require("../models/Points");
const phones = require("./phone");
const { heldByRider } = require("./cash");
const { ACCOUNT_DELETE_DAYS, APP_NAME } = require("../config/constants");
const { fail } = require("../utils/http");
const { sendEmailLater } = require("../utils/email");
const templates = require("../utils/emailTemplates");
const { disconnectUser } = require("../socket");

const DAY = 24 * 60 * 60 * 1000;

// Asking again keeps the first date.
async function scheduleDeletion(user) {
  if (user.deleteAt) return user;
  user.deleteAt = new Date(Date.now() + ACCOUNT_DELETE_DAYS * DAY);
  await user.save();
  sendEmailLater({ to: user.email, subject: `Your ${APP_NAME} account will be deleted`, html: templates.deletionScheduled(user) });
  return user;
}

// Once the day has come it may already be under way, so it can't be stopped then.
async function keep(user) {
  if (!user.deleteAt) return user;
  const kept = await User.findOneAndUpdate({ _id: user._id, deleteAt: { $gt: new Date() } }, { $unset: { deleteAt: 1 } }, { returnDocument: "after" });
  return kept || fail(409, "This account is already being deleted");
}

// An order still on its way needs its customer. So does cash not yet handed in, for
// someone who used to be a rider.
const inUse = async ({ _id }) =>
  (await Order.exists({ $or: [{ user: _id }, { deliveryPerson: _id }], status: { $nin: ["Delivered", "Cancelled"] } })) ||
  (await heldByRider(_id)).size > 0;

// Past orders stay for the sales figures, without anything that says whose they were.
// The account itself goes last: if a step fails, the next round does them all again.
async function erase(user) {
  await phones.retire(user);
  await Order.updateMany(
    { user: user._id },
    { $unset: { "deliveryAddress.label": 1, "deliveryAddress.addressLine": 1, "deliveryAddress.landmark": 1, "deliveryAddress.location": 1, "counter.phone": 1, note: 1 } },
    { timestamps: false }
  );
  await Address.deleteMany({ user: user._id });
  await Points.deleteMany({ user: user._id });
  await User.deleteOne({ _id: user._id });
  disconnectUser(user._id);
  sendEmailLater({ to: user.email, subject: `Your ${APP_NAME} account is deleted`, html: templates.accountDeleted(user.name) });
}

// Deletes the accounts whose day has come. Runs when the server starts and every hour.
// An account the restaurant disabled stays, or its owner could simply sign up again.
async function deleteDue() {
  try {
    const due = await User.find({ deleteAt: { $lte: new Date() }, role: "user", isActive: { $ne: false } });
    for (const user of due) {
      try {
        if (await inUse(user)) await User.updateOne({ _id: user._id }, { $set: { deleteAt: new Date(Date.now() + DAY) } });
        else await erase(user);
      } catch (err) {
        console.error(`Deleting account ${user._id} failed:`, err.message);
      }
    }
  } catch (err) {
    console.error("Deleting accounts failed:", err.message);
  }
}

module.exports = { scheduleDeletion, keep, deleteDue };
