import { ApiError } from "../../../utils/ApiError.js";
// Keep the legacy website error handler unchanged; use this only for mobile routes.
export function mobileErrorHandler(error, req, res, next) {
  if (res.headersSent) return next(error);
  let statusCode = 500, message = "Something went wrong. Please try again", errors = [];
  if (error instanceof ApiError && Number.isInteger(error.status) && error.status >= 400 && error.status <= 599) {
    statusCode = error.status;
    message = error.message;
    // Only expose our own missing-field objects, not validation internals or user data.
    if (statusCode === 422 && Array.isArray(error.errors)) errors = error.errors.filter(v => v && typeof v.field === "string").map(v => ({ field: v.field }));
  } else if (error.type === "entity.parse.failed") {
    statusCode = 400; message = "Invalid JSON body";
  } else if (error.type === "entity.too.large") {
    statusCode = 413; message = "Request body too large";
  } else if (error.code === 11000) {
    statusCode = 409; message = "Conflicting record. Please sign in again or contact support";
  } else if (error.name === "ValidationError" || error.name === "CastError") {
    statusCode = 400; message = "Invalid data";
  } else if (["MongoNetworkError", "MongoServerSelectionError", "MongooseServerSelectionError"].includes(error.name)) {
    statusCode = 503; message = "Service temporarily unavailable";
  }
  if (statusCode >= 500) console.error("[mobile] Request failed", { statusCode, name: error.name, code: typeof error.code === "number" ? error.code : undefined });
  return res.status(statusCode).json({ statusCode, data: null, message, success: false, errors });
}

