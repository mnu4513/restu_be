// Road distance between two map pins, for delivery fees.
//
// Uses an OSRM routing server (OpenStreetMap roads); the public demo server is the
// default and is fine for one lookup per saved address. Set ROUTING_URL to use your own.
// If routing fails, falls back to the straight-line distance times ROAD_FACTOR, since
// roads rarely run straight.
const ROUTING_URL = (process.env.ROUTING_URL || "https://router.project-osrm.org").replace(/\/$/, "");
const ROAD_FACTOR = Number(process.env.ROAD_FACTOR) || 1.3;
const TIMEOUT_MS = 5000;

const round1 = (n) => Math.round(n * 10) / 10;

function straightKm(a, b) {
  const rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

async function roadKm(from, to) {
  const url = `${ROUTING_URL}/route/v1/driving/${from.lng},${from.lat};${to.lng},${to.lat}?overview=false`;
  const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { "User-Agent": "restu-delivery/1.0" } });
  if (!res.ok) throw new Error(`routing answered ${res.status}`);
  const data = await res.json();
  const route = data.routes?.[0];
  if (data.code !== "Ok" || !route) throw new Error(`no route (${data.code})`);
  // The route starts and ends on the nearest mapped road; add the stretch from each
  // pin to that road (common for village homes on unmapped lanes).
  const offRoad = (data.waypoints || []).reduce((s, w) => s + (w.distance || 0), 0);
  return (route.distance + offRoad) / 1000;
}

// -> { km, source: "road" | "estimate" }
async function measure(from, to) {
  const straight = straightKm(from, to);
  try {
    const road = await roadKm(from, to);
    return { km: round1(Math.max(road, straight)), source: "road" };
  } catch (err) {
    console.warn("🗺️  Road distance unavailable, estimating:", err.message);
    return { km: round1(straight * ROAD_FACTOR), source: "estimate" };
  }
}

module.exports = { measure, straightKm };
