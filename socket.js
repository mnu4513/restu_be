const { Server } = require("socket.io");
const { userFromToken } = require("./middleware/authMiddleware");

let io;

// Rooms: "user:<id>" for each signed-in person, "admins" for every admin,
// "team" for admins and store staff (who watch online orders).
function initSocket(server, corsOrigin) {
  io = new Server(server, { cors: { origin: corsOrigin, methods: ["GET", "POST"] } });

  io.use(async (socket, next) => {
    const user = socket.handshake.auth?.token ? await userFromToken(socket.handshake.auth.token) : null;
    if (!user || user.isActive === false) return next(new Error("unauthorized"));
    socket.data.user = user;
    next();
  });

  io.on("connection", (socket) => {
    const { user } = socket.data;
    socket.join(`user:${user._id}`);
    if (user.role === "admin") socket.join("admins");
    if (user.role === "admin" || user.role === "staff") socket.join("team");
  });
}

const idOf = (ref) => (ref && ref._id ? ref._id : ref)?.toString();

// Tells everyone who cares about an order that it changed: its customer,
// its delivery person, the admins and the staff.
function emitOrderUpdate(order, { isNew = false } = {}) {
  if (!io || !order) return;
  const rooms = ["team", `user:${idOf(order.user)}`];
  const rider = idOf(order.deliveryPerson);
  if (rider) rooms.push(`user:${rider}`);
  io.to(rooms).emit(isNew ? "orderCreated" : "orderUpdated", order);
}

// When a rider is taken off an order, they need to see it disappear.
function emitOrderRemoved(riderId, orderId) {
  if (!io || !riderId) return;
  io.to(`user:${riderId}`).emit("orderRemoved", { _id: orderId.toString() });
}

// A rider's cash balance changed (a handover was recorded or undone).
function emitCashUpdate(riderId) {
  if (!io || !riderId) return;
  io.to(["admins", `user:${riderId}`]).emit("cashUpdated", { rider: riderId.toString() });
}

// A rider's position, to the customer of an order they're carrying and the team.
function emitRiderLocation(order, location) {
  if (!io) return;
  io.to(["team", `user:${idOf(order.user)}`]).emit("riderLocation", { order: idOf(order), ...location });
}

// Online ordering opened or closed (by the hours or by hand). Goes to everyone signed
// in, so who changed it is left out.
function emitStoreStatus({ open, message, opensAt, closesAt, hours }) {
  if (io) io.emit("storeStatus", { open, message, opensAt, closesAt, hours });
}

// Drops a user's live connections, e.g. after their account is disabled or their
// role changes; the app reconnects and joins the rooms its role allows now.
function disconnectUser(userId) {
  if (io && userId) io.in(`user:${userId}`).disconnectSockets(true);
}

module.exports = { initSocket, emitOrderUpdate, emitOrderRemoved, emitCashUpdate, emitRiderLocation, emitStoreStatus, disconnectUser };
