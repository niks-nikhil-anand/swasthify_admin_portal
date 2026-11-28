import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import bcrypt from "bcrypt";
import { SignJWT } from "jose";
import { cookies } from "next/headers";
import { logAuthEvent } from "@/lib/auth-tracking";
import { admin } from "@/lib/firebase-admin";
import { checkLoginRateLimit, clearLoginRateLimit, recordFailedLogin } from "@/lib/auth-rate-limit";

const JWT_SECRET = process.env.JWT_SECRET;
const SUPPORTED_ROLES = new Set(["SUPER_ADMIN", "ADMIN", "DOCTOR", "PATIENT", "LAB", "PHARMACY"]);

function failure(status, error, code, headers = {}) {
  return NextResponse.json({ error, code }, { status, headers });
}

function isFirebaseUnavailable(error) {
  const code = typeof error?.code === "string" ? error.code : "";
  return code === "auth/internal-error" || code === "auth/network-request-failed" || code === "app/network-error" || code === "app/network-timeout";
}

function isDatabaseUnavailable(error) {
  const code = typeof error?.code === "string" ? error.code : "";
  return ["P1001", "P1002", "P1003", "P1008", "P1017", "P2010", "P2021"].includes(code) || ["ETIMEDOUT", "ECONNRESET", "ECONNREFUSED"].includes(code);
}

export async function POST(req) {
  if (!JWT_SECRET) {
    return failure(503, "Please try again later", "SERVICE_UNAVAILABLE", { "Retry-After": "30" });
  }

  let body;

  try {
    body = await req.json();
  } catch {
    return failure(400, "Invalid request parameters", "INVALID_REQUEST");
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return failure(400, "Invalid request parameters", "INVALID_REQUEST");
  }

  const inputFields = ["email", "mobile", "password", "otp", "firebaseToken", "role"];
  if (inputFields.some((field) => body[field] !== undefined && typeof body[field] !== "string")) {
    return failure(400, "Invalid request parameters", "INVALID_REQUEST");
  }

  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const mobile = typeof body.mobile === "string" ? body.mobile.trim() : "";
  const password = typeof body.password === "string" ? body.password : "";
  const otp = typeof body.otp === "string" ? body.otp.trim() : "";
  const firebaseToken = typeof body.firebaseToken === "string" ? body.firebaseToken : "";
  const role = typeof body.role === "string" ? body.role.trim().toUpperCase() : "";
  const normalizedRole = role === "SUPERADMIN" ? "SUPER_ADMIN" : role;
  const providedIdentifiers = Number(Boolean(email)) + Number(Boolean(mobile));
  const providedCredentials = Number(Boolean(password)) + Number(Boolean(otp)) + Number(Boolean(firebaseToken));

  if (providedIdentifiers !== 1 || providedCredentials !== 1 || !normalizedRole) {
    return failure(400, "Invalid request parameters", "INVALID_REQUEST");
  }

  if (!SUPPORTED_ROLES.has(normalizedRole)) {
    return failure(422, "Please check your input", "VALIDATION_ERROR");
  }

  if ((email && (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254)) ||
      (mobile && !/^\+?[0-9]{7,15}$/.test(mobile)) ||
      (password && password.length > 1024) ||
      (otp && otp.length > 32) ||
      (firebaseToken && firebaseToken.length > 8192)) {
    return failure(422, "Please check your input", "VALIDATION_ERROR");
  }

  if ((firebaseToken && !mobile) || (!firebaseToken && !email)) {
    return failure(400, "Invalid request parameters", "INVALID_REQUEST");
  }

  try {
    const forwardedFor = req.headers.get("x-forwarded-for") || "";
    const clientIp = req.headers.get("x-real-ip") || forwardedFor.split(",")[0].trim() || "unknown";
    const rateLimit = await checkLoginRateLimit({ identifier: email || mobile, ip: clientIp });
    if (rateLimit.limited) {
      return failure(429, "Too many login attempts", "RATE_LIMITED", { "Retry-After": String(rateLimit.retryAfter) });
    }

    const rejectCredentials = async () => {
      await recordFailedLogin(rateLimit);
      return failure(401, "Invalid email or password", "INVALID_CREDENTIALS");
    };

    const user = await db.user.findUnique({
      where: email ? { email } : { phone: mobile },
    });

    // Do not reveal whether an account exists.
    if (!user) {
      return rejectCredentials();
    }

    if (user.status !== "ACTIVE") {
      return failure(403, "Your account has been disabled", "ACCOUNT_DISABLED");
    }

    if (firebaseToken) {
      let decodedToken;
      try {
        decodedToken = await admin.auth().verifyIdToken(firebaseToken);
      } catch (error) {
        if (isFirebaseUnavailable(error)) {
          return failure(502, "Authentication service unavailable", "AUTH_SERVICE_UNAVAILABLE", { "Retry-After": "30" });
        }
        return rejectCredentials();
      }

      const verifiedPhone = decodedToken.phone_number;
      const normalizedVerifiedPhone = typeof verifiedPhone === "string" ? verifiedPhone.replace(/\D/g, "") : "";
      const normalizedRequestedPhone = mobile.replace(/\D/g, "");
      if (!normalizedVerifiedPhone || !normalizedVerifiedPhone.endsWith(normalizedRequestedPhone)) {
        return rejectCredentials();
      }
    } else if (otp) {
      if (!user.loginOtp || !user.otpExpiry || new Date() > user.otpExpiry) {
        return rejectCredentials();
      }

      const isOtpValid = await bcrypt.compare(otp, user.loginOtp);
      if (!isOtpValid) {
        return rejectCredentials();
      }

      await db.user.update({
        where: { id: user.id },
        data: { loginOtp: null, otpExpiry: null },
      });
    } else {
      if (!user.password || !(await bcrypt.compare(password, user.password))) {
        return rejectCredentials();
      }
    }

    if (user.role !== normalizedRole) {
      return failure(403, "Unauthorized for this role", "ROLE_FORBIDDEN");
    }

    const secret = new TextEncoder().encode(JWT_SECRET);
    const token = await new SignJWT({
      userId: user.id,
      role: user.role,
      email: user.email,
    })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuedAt()
      .setExpirationTime("24h")
      .sign(secret);

    const cookieName = normalizedRole === "SUPER_ADMIN" ? "SUPER_ADMIN" : normalizedRole === "PATIENT" ? "PATIENT" : normalizedRole === "DOCTOR" ? "DOCTOR" : normalizedRole === "LAB" ? "LAB" : "token";
    const cookieStore = await cookies();
    cookieStore.set(cookieName, token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      maxAge: 60 * 60 * 24,
      path: "/",
    });

    // Auth-event tracking is best-effort and must not fail sign-in.
    await logAuthEvent(user.id, "SIGN_IN");
    try {
      await clearLoginRateLimit({ identifier: email || mobile });
    } catch {
      // Counter cleanup is best-effort; the current window will expire naturally.
    }

    return NextResponse.json({
      message: "Login successful",
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
      },
      token,
    });
  } catch (error) {
    const code = typeof error?.code === "string" ? error.code : "";
    const databaseCode = error && typeof error === "object" && error.meta && typeof error.meta.code === "string"
      ? error.meta.code
      : undefined;
    console.error("Login request failed", { name: error instanceof Error ? error.name : "UnknownError", code, databaseCode });
    if (isFirebaseUnavailable(error)) {
      return failure(502, "Authentication service unavailable", "AUTH_SERVICE_UNAVAILABLE", { "Retry-After": "30" });
    }
    if (isDatabaseUnavailable(error)) {
      return failure(503, "Please try again later", "SERVICE_UNAVAILABLE", { "Retry-After": "30" });
    }
    return failure(500, "Something went wrong", "INTERNAL_ERROR");
  }
}
