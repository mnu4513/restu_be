// Small helpers so every route returns errors the same way: { success: false, message }.

class AppError extends Error {
  constructor(status, message, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

const fail = (status, message, details) => {
  throw new AppError(status, message, details);
};

// Wraps an async route so a thrown error reaches the error handler.
const handle = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const isObjectId = (value) => typeof value === "string" && /^[0-9a-fA-F]{24}$/.test(value);

const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const errorHandler = (err, req, res, _next) => {
  let status = err.status || 500;
  let message = err.message || "Something went wrong";

  if (err.name === "ValidationError") {
    status = 400;
    message = Object.values(err.errors)[0]?.message || "Invalid data";
  } else if (err.name === "CastError") {
    status = 400;
    message = `Invalid ${err.path}`;
  } else if (err.code === 11000) {
    status = 409;
    const field = Object.keys(err.keyValue || {})[0] || "value";
    message = `That ${field === "number" ? "phone number" : field} is already in use`;
  } else if (err.type === "entity.parse.failed") {
    status = 400;
    message = "Malformed JSON body";
  } else if (err.code === "LIMIT_FILE_SIZE") {
    status = 413;
    message = "Image must be 5 MB or smaller";
  }

  if (status >= 500) {
    console.error(`[${req.method} ${req.originalUrl}]`, err);
    // Our own AppErrors are written for customers; anything else may carry internals.
    if (!(err instanceof AppError)) message = "Something went wrong on our side. Please try again";
  }
  res.status(status).json({ success: false, message, ...(err.details ? { details: err.details } : {}) });
};

module.exports = { AppError, fail, handle, isObjectId, escapeRegex, errorHandler };
