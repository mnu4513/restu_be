const { Server } = require("socket.io");
const { userFromToken } = require("./middleware/authMiddleware");

let io;

// Rooms: "user:<id>" for each signed-in person, "admins" for every admin.
function initSocket(server, corsOrigin) {
  io = new Server(server, { cors: { origin: corsOrigin, methods: ["GET", "POST"] } });

  io.use(async (socket, next) => {
    const user = socket.handshake.auth?.token ? await userFromToken(socket.handshake.auth.token) : null;
    if (!user) return next(new Error("unauthorized"));
    socket.data.user = user;
    next();
  });

  io.on("connection", (socket) => {
    const { user } = socket.data;
    socket.join(`user:${user._id}`);
    if (user.role === "admin") socket.join("admins");
  });
}

const idOf = (ref) => (ref && ref._id ? ref._id : ref)?.toString();

// Tells everyone who cares about an order that it changed: its customer,
// its delivery person and the admins.
function emitOrderUpdate(order, { isNew = false } = {}) {
  if (!io || !order) return;
  const rooms = ["admins", `user:${idOf(order.user)}`];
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

module.exports = { initSocket, emitOrderUpdate, emitOrderRemoved, emitCashUpdate };
