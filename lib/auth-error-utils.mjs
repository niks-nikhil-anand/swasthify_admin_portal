export async function fetchWithTimeout(input, init = {}, timeoutMs = 15000) {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } finally {
    window.clearTimeout(timeout);
  }
}

export async function readAuthApiErrorBody(response) {
  try {
    const body = await response.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) return {};

    return {
      code: typeof body.code === "string" ? body.code : undefined,
      error: typeof body.error === "string" ? body.error : undefined,
    };
  } catch {
    return {};
  }
}

export function getAuthErrorMessage(status, code) {
  switch (code) {
    case "INVALID_REQUEST":
    case "VALIDATION_ERROR":
      return "Please check your email and password.";
    case "INVALID_CREDENTIALS":
      return "Invalid email or password. Please try again.";
    case "ACCOUNT_DISABLED":
      return "Your account has been disabled. Please contact support.";
    case "ROLE_FORBIDDEN":
      return "Your account does not have permission to sign in.";
    case "RATE_LIMITED":
      return "Too many failed login attempts. Please try again after the indicated time.";
    case "AUTH_SERVICE_UNAVAILABLE":
      return "Authentication service is temporarily unavailable. Please try again.";
    case "SERVICE_UNAVAILABLE":
      return "Our service is temporarily unavailable. Please try again later.";
    case "INTERNAL_ERROR":
      return "Something went wrong. Please try again later.";
  }

  switch (status) {
    case 400:
    case 422:
      return "Please check your email and password.";
    case 401:
    case 404:
      return "Invalid email or password. Please try again.";
    case 403:
      return "Your account does not have permission to sign in.";
    case 429:
      return "Too many failed login attempts. Please try again after the indicated time.";
    case 502:
      return "Authentication service is temporarily unavailable. Please try again.";
    case 503:
      return "Our service is temporarily unavailable. Please try again later.";
    default:
      return "Something went wrong. Please try again later.";
  }
}

export function parseRetryAfter(value, now = Date.now()) {
  if (!value) return null;

  if (/^-?\d+(?:\.\d+)?$/.test(value.trim())) {
    const seconds = Number(value);
    if (!Number.isFinite(seconds) || seconds < 0) return null;
    return Math.min(Math.ceil(seconds), 24 * 60 * 60);
  }

  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return null;
  return Math.min(Math.max(0, Math.ceil((timestamp - now) / 1000)), 24 * 60 * 60);
}

export function formatRetryDuration(totalSeconds) {
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes === 0) return `${seconds}s`;
  if (seconds === 0) return `${minutes}m`;
  return `${minutes}m ${seconds}s`;
}
