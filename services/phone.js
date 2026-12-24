const User = require("../models/User");
const PhoneUse = require("../models/PhoneUse");
const { PHONE } = require("../config/constants");
const { fail } = require("../utils/http");

const YEAR = 365 * 24 * 60 * 60 * 1000;

// Accounts that have used this number in the last year, including whoever has
// it now (accounts from before this was recorded count through that).
async function accountsUsing(number) {
  const [uses, holder] = await Promise.all([
    PhoneUse.find({ number, at: { $gte: new Date(Date.now() - YEAR) } }).select("user").lean(),
    User.findOne({ number }).select("_id").lean(),
  ]);
  const ids = new Set(uses.map((u) => u.user.toString()));
  if (holder) ids.add(holder._id.toString());
  return { ids, holder: holder?._id.toString() || null };
}

// Throws unless `userId` (or a new account, when absent) may use this number.
async function checkAvailable(number, userId) {
  const { ids, holder } = await accountsUsing(number);
  const me = userId ? userId.toString() : null;
  if (holder && holder !== me) fail(409, "That mobile number is already registered");
  if (me) ids.delete(me);
  if (ids.size >= PHONE.accountsPerYear) {
    fail(409, `This mobile number has already been used by ${PHONE.accountsPerYear} accounts in the last year. Please use another number`);
  }
}

// Remembers that this account used this number (now).
const record = (number, userId) =>
  PhoneUse.updateOne({ number, user: userId }, { $set: { at: new Date() } }, { upsert: true }).catch((err) => {
    if (err.code !== 11000) throw err;
  });

// A new account takes over the cash-on-delivery block of any account that used
// its number in the last year, so a new sign-up doesn't undo it.
async function inheritedCodBlock(number) {
  const { ids } = await accountsUsing(number);
  if (!ids.size) return null;
  const blocked =
    (await User.findOne({ _id: { $in: [...ids] }, "cod.blocked": true }).select("cod").lean()) ||
    (await PhoneUse.findOne({ number, user: { $in: [...ids] }, "cod.blocked": true }).lean());
  return blocked ? { ...blocked.cod, reason: `${blocked.cod.reason || "Cash on delivery turned off"}, on another account with this number` } : null;
}

// The account is being deleted. Its numbers are remembered for one more year, so that
// deleting and signing up again doesn't undo a cash-on-delivery block or what is owed.
async function retire(user) {
  await record(user.number, user._id);
  await PhoneUse.updateMany(
    { user: user._id },
    { $set: { expiresAt: new Date(Date.now() + YEAR), ...(user.cod?.blocked ? { cod: user.cod } : {}) } }
  );
}

// Ids of deleted accounts that had this number in the last year.
const deletedAccounts = (number) => PhoneUse.distinct("user", { number, expiresAt: { $gt: new Date() } });

module.exports = { checkAvailable, record, inheritedCodBlock, retire, deletedAccounts };
