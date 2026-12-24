const Menu = require("../models/Menu");

// The whole menu in memory (without costs), so browsing and searching never wait for the
// database. Whatever changes an item calls clear(); changes made elsewhere (a script,
// another server) show up after FRESH. Orders are still priced from the database.
const FRESH = 30 * 1000;
const USABLE = 5 * 60 * 1000; // older than this, wait for the new list instead
let cached; // { items, at }
let loading; // the lookup under way
let version = 0;

function load() {
  const started = version;
  const lookup = Menu.find()
    .lean()
    .then((items) => {
      // Not when an item changed meanwhile: this list may be from before that.
      if (started === version) cached = { items, at: Date.now() };
      return items;
    })
    .finally(() => {
      if (loading === lookup) loading = undefined;
    });
  loading = lookup;
  return lookup;
}

// Every item. The list is shared: copy it before sorting, and don't change the items.
async function all() {
  const age = cached ? Date.now() - cached.at : Infinity;
  if (age < FRESH) return cached.items;
  const next = loading || load();
  if (age >= USABLE) return next;
  next.catch((err) => console.warn("[menu] couldn't refresh:", err.message));
  return cached.items;
}

function clear() {
  version += 1;
  cached = undefined;
  loading = undefined;
}

module.exports = { all, clear };
