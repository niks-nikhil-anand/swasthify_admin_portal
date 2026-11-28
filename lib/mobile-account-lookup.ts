import { db } from "@/lib/db";
import type { Role } from "@prisma/client";
import { normalizeIndianMobile } from "@/lib/mobile-phone.mjs";

export async function findUserByMobile(mobile: string, role: string) {
  const normalized = normalizeIndianMobile(mobile);
  if (!normalized) return null;

  const matches = await db.user.findMany({
    where: { phone: { in: normalized.variants }, role: role.toUpperCase() as Role },
    select: { id: true, status: true },
    take: 2,
  });

  // Ambiguous legacy phone records must not be used to start an OTP flow.
  return matches.length === 1 ? matches[0] : null;
}

export async function findUserForMobileSignIn(mobile: string, role: string) {
  const normalized = normalizeIndianMobile(mobile);
  if (!normalized) return null;

  const matches = await db.user.findMany({
    where: { phone: { in: normalized.variants }, role: role.toUpperCase() as Role },
    select: { id: true, status: true, email: true, role: true, name: true },
    take: 2,
  });

  // Ambiguous legacy phone records must not be used to authenticate an account.
  return matches.length === 1 ? matches[0] : null;
}

export async function findPatientByMobile(mobile: string) {
  return findUserByMobile(mobile, "PATIENT");
}
