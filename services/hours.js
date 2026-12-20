const Setting = require("../models/Setting");
const { STORE_HOURS } = require("../config/constants");

// Online ordering opens and closes by the store's hours (India time). Admin or
// staff can override that: close now (the kitchen is busy, a holiday) or open
// outside hours, either for a while or until someone changes it back.
const HOURS_KEY = "storeHours";
const OVERRIDE_KEY = "storeOverride";
const OFFSET = STORE_HOURS.timeZoneOffsetMinutes * 60 * 1000;
const DAY = 24 * 60 * 60 * 1000;
const TTL = 30 * 1000;
let cached; // { hours, override, at }

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;
const minutesOf = (hhmm) => {
  const [, h, m] = TIME.exec(hhmm);
  return Number(h) * 60 + Number(m);
};
// "23:00" -> "11:00 PM"
const label = (hhmm) => {
  const total = minutesOf(hhmm);
  const h = Math.floor(total / 60);
  const m = total % 60;
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
};
const timeLabel = (date) => {
  const local = new Date(date.getTime() + OFFSET);
  return label(`${String(local.getUTCHours()).padStart(2, "0")}:${String(local.getUTCMinutes()).padStart(2, "0")}`);
};

async function load() {
  if (cached && Date.now() - cached.at < TTL) return cached;
  const docs = await Setting.find({ key: { $in: [HOURS_KEY, OVERRIDE_KEY] } }).lean();
  const get = (k) => docs.find((d) => d.key === k)?.value;
  const saved = get(HOURS_KEY);
  const hours = saved && TIME.test(saved.open) && TIME.test(saved.close) ? { open: saved.open, close: saved.close } : { open: STORE_HOURS.open, close: STORE_HOURS.close };
  cached = { hours, override: get(OVERRIDE_KEY) || null, at: Date.now() };
  return cached;
}

// Whether the hours say open at `now`, and when that next changes.
function scheduled(hours, now) {
  const o = minutesOf(hours.open);
  const c = minutesOf(hours.close);
  const local = new Date(now.getTime() + OFFSET);
  const dayStart = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) - OFFSET;
  const m = local.getUTCHours() * 60 + local.getUTCMinutes();
  // Closing after midnight (e.g. 18:00–02:00) wraps past the day.
  const open = o < c ? m >= o && m < c : m >= o || m < c;
  // The next open/close time after now.
  const next = (mins) => {
    const t = dayStart + mins * 60000;
    return new Date(t > now.getTime() ? t : t + DAY);
  };
  return { open, opensAt: open ? null : next(o), closesAt: open ? next(c) : null };
}

// -> { open, auto, message, opensAt?, closesAt?, hours, override? }
async function status(now = new Date()) {
  const { hours, override } = await load();
  const plan = scheduled(hours, now);
  const live = override && (!override.until || new Date(override.until) > now) ? override : null;
  const base = { hours: { ...hours, label: `${label(hours.open)} – ${label(hours.close)}` } };

  if (live) {
    const until = live.until ? new Date(live.until) : null;
    if (live.state === "closed") {
      // Until a set time; or, "until I reopen", until someone does.
      const opensAt = until && (scheduled(hours, until).open ? until : scheduled(hours, until).opensAt);
      return {
        ...base,
        open: false,
        auto: false,
        reason: live.reason || "",
        opensAt,
        override: live,
        message: `Online orders are paused${live.reason ? `: ${live.reason}` : ""}. ${opensAt ? `We're back at ${timeLabel(opensAt)}` : "We'll be back soon"}.`,
      };
    }
    return { ...base, open: true, auto: false, closesAt: until, override: live, message: until ? `Open until ${timeLabel(until)}` : "Open" };
  }
  if (plan.open) return { ...base, open: true, auto: true, closesAt: plan.closesAt, message: `Open until ${timeLabel(plan.closesAt)}` };
  const tomorrow = new Date(plan.opensAt.getTime() + OFFSET).getUTCDate() !== new Date(now.getTime() + OFFSET).getUTCDate();
  return {
    ...base,
    open: false,
    auto: true,
    opensAt: plan.opensAt,
    message: `We're closed right now. We open ${tomorrow ? "tomorrow " : ""}at ${timeLabel(plan.opensAt)}.`,
  };
}

// Online orders can't be placed while closed (the counter isn't affected).
async function assertOpen() {
  const s = await status();
  if (!s.open) throw Object.assign(new Error(s.message), { status: 409, code: "STORE_CLOSED" });
}

async function setHours({ open, close } = {}) {
  if (!TIME.test(open || "") || !TIME.test(close || "")) throw Object.assign(new Error("Times look like 11:00 or 23:30"), { status: 400 });
  if (open === close) throw Object.assign(new Error("Opening and closing times can't be the same"), { status: 400 });
  await Setting.updateOne({ key: HOURS_KEY }, { $set: { value: { open, close } } }, { upsert: true });
  cached = null;
}

// state "closed" | "open" for `minutes` (or until the next scheduled change when
// `untilNext`, or until changed back when neither); "auto" goes back to the hours.
async function setOverride({ state, minutes, untilNext, reason }, by) {
  if (state === "auto") {
    await Setting.deleteOne({ key: OVERRIDE_KEY });
    cached = null;
    return;
  }
  if (!["closed", "open"].includes(state)) throw Object.assign(new Error("Choose open or closed"), { status: 400 });
  const now = new Date();
  let until = null;
  if (untilNext) {
    const plan = scheduled((await load()).hours, now);
    until = state === "closed" ? plan.opensAt || scheduled((await load()).hours, plan.closesAt).opensAt : plan.closesAt || scheduled((await load()).hours, plan.opensAt).closesAt;
  } else if (minutes !== undefined && minutes !== null) {
    const m = Number(minutes);
    if (!Number.isFinite(m) || m < 5 || m > 7 * 24 * 60) throw Object.assign(new Error("Choose between 5 minutes and 7 days"), { status: 400 });
    until = new Date(now.getTime() + m * 60000);
  }
  const value = {
    state,
    until,
    reason: String(reason || "").trim().slice(0, 80),
    by: { id: by?._id, name: by?.name, role: by?.role },
    at: now,
  };
  await Setting.updateOne({ key: OVERRIDE_KEY }, { $set: { value } }, { upsert: true });
  cached = null;
}

module.exports = { status, assertOpen, setHours, setOverride, scheduled, label };
