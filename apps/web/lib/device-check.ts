import { createHash, randomBytes } from "node:crypto";
import {
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON
} from "@simplewebauthn/server";
import { createSupabaseAdminClient } from "./supabase/server-admin";
import { createSupabaseRouteClient } from "./supabase/server-session";
import { addDays, dayKeyInZone, startOfDayInZone } from "./today/station-day";

// One check by the person's own device, after the password (Face ID, fingerprint, or the
// computer's PIN). The portal asks for it once for all the apps; each app checks the device's
// answer by itself. This file is this app's side of it; the routes are under /api/portal/device
// and the tables in db/migrations/022_portal_device_check.sql. The fuel station has the same file:
// a change to how the answers are checked goes in both, and in the portal (src/lib/sso.ts there).
//
// How one answer serves every app without the apps talking to each other:
//   1. the portal asks each app for a one-time number (newNumber), for the session it has there;
//   2. it mixes the numbers into ONE question (questionOf) and the device signs it once;
//   3. it sends the signed answer and the list of numbers to each app. Each app works the
//      question out again from the list, checks that its own number is in it (takeNumber: for
//      this session, not used before, not older than two minutes), and checks the signature
//      against the key it keeps for that person.
// A session that passed is written in portal_device_sessions; requireRole (lib/auth/require-role.ts)
// refuses the others when the switch is on "required".
//
// A device set up before this app had the check (or before the person had an account here) is
// taken on at its first answer: the portal passes along the public half of its key, which
// another app gave it, and the answer proves the device holds the other half. That is accepted
// exactly when a new device would be (see canSetUp), so it opens nothing more than a set-up does.
//
// The check itself is the web standard behind Face ID sign-in (WebAuthn), done by a library.

const PORTAL_ORIGIN = (process.env.NEXT_PUBLIC_PORTAL_URL ?? "").replace(/\/+$/, "");

/** The site the devices are set up for: the portal's own name, so one set-up serves every app. */
function portalHost() {
  try {
    return new URL(PORTAL_ORIGIN).hostname;
  } catch {
    return "";
  }
}

const NUMBER_LASTS_MS = 2 * 60_000;
const MOST_DEVICES = 8;
const NUMBER = /^[A-Za-z0-9_-]{40,100}$/;

export type Caller = { userId: string; sessionId: string; email: string };
export type Purpose = "setup" | "confirm";

/**
 * The person making the request and the session they make it with; null when nobody is signed in.
 *
 * It does not ask whether the session passed the check: these routes are how it passes. Nor
 * whether the account has a place in this app: second_step_missing() (migration 022) wants the
 * check from every sign-in but a collector's, so every sign-in must be able to pass it. What the
 * person may then do here is for requireRole() to say.
 */
export async function caller(): Promise<Caller | null> {
  const supabase = createSupabaseRouteClient();
  const {
    data: { user }
  } = await supabase.auth.getUser();
  if (!user) return null;
  const { data } = await supabase.auth.getClaims();
  const claims = data?.claims;
  if (!claims || claims.sub !== user.id || typeof claims.session_id !== "string" || !claims.session_id) {
    return null;
  }
  return { userId: user.id, sessionId: claims.session_id, email: user.email ?? "" };
}

export type DeviceMode = "off" | "invite" | "required";

export type DeviceState = {
  /** The switch: "off", "invite" (people are offered to set up) or "required". Always "off" for a collector. */
  mode: DeviceMode;
  /** This account must pass when the switch is on "required": everyone but a collector. */
  required: boolean;
  /** This session passed the check. */
  passed: boolean;
  /** The owner unblocked this person: the password alone is enough for now. */
  unblocked: boolean;
  /** The devices set up for this person. publicKey is the public half of the device's key. */
  keys: { id: string; transports: string[]; publicKey: string }[];
  /** A new device would be accepted from this session now. */
  canSetUp: boolean;
};

/** Collectors are never asked: they work on the road, with one password. The same as in migration 022. */
export function isExempt(role: unknown): boolean {
  return role === "collector";
}

export async function deviceState(who: Caller): Promise<DeviceState> {
  const admin = createSupabaseAdminClient();
  const [mode, keys, session, pass, account] = await Promise.all([
    admin.from("portal_device_switch").select("mode").maybeSingle(),
    admin
      .from("portal_device_keys")
      .select("credential_id, transports, public_key")
      .eq("user_id", who.userId)
      .order("created_at"),
    admin
      .from("portal_device_sessions")
      .select("session_id")
      .eq("session_id", who.sessionId)
      .eq("user_id", who.userId)
      .maybeSingle(),
    admin
      .from("portal_device_passes")
      .select("valid_until")
      .eq("user_id", who.userId)
      .gt("valid_until", new Date().toISOString())
      .maybeSingle(),
    admin.from("app_users").select("role").eq("email", who.email).maybeSingle()
  ]);
  if (mode.error || keys.error || session.error || pass.error || account.error)
    throw new Error("The device check could not be read.");
  const known = (keys.data ?? []).map((key) => ({
    id: key.credential_id as string,
    transports: (key.transports as string[] | null) ?? [],
    publicKey: key.public_key as string
  }));
  const passed = session.data !== null;
  const unblocked = pass.data !== null;
  const required = !isExempt(account.data?.role);
  return {
    mode: required ? ((mode.data?.mode as DeviceMode | undefined) ?? "off") : "off",
    required,
    passed,
    unblocked,
    keys: known,
    // The first device, a device added from a session that passed, or after the owner's "Unblock".
    canSetUp: known.length < MOST_DEVICES && (known.length === 0 || passed || unblocked)
  };
}

/** A one-time number for this session: the app's part of the question the device will answer. */
export async function newNumber(who: Caller, purpose: Purpose): Promise<string> {
  const admin = createSupabaseAdminClient();
  // One number at a time per session and purpose; and the expired ones of anyone go while here.
  await admin.from("portal_device_nonces").delete().lt("expires_at", new Date().toISOString());
  await admin.from("portal_device_nonces").delete().eq("session_id", who.sessionId).eq("purpose", purpose);
  const nonce = randomBytes(32).toString("base64url");
  const { error } = await admin.from("portal_device_nonces").insert({
    nonce,
    user_id: who.userId,
    session_id: who.sessionId,
    purpose,
    expires_at: new Date(Date.now() + NUMBER_LASTS_MS).toISOString()
  });
  if (error) throw new Error("The device check could not start.");
  return nonce;
}

/** What the portal sends with an answer: the one-time numbers of every app, this app's included. */
export function readNumbers(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length < 1 || value.length > 8) return null;
  if (!value.every((part): part is string => typeof part === "string" && NUMBER.test(part))) return null;
  return new Set(value).size === value.length ? value : null;
}

/** The single question the device answers: every app's number, in a fixed order, hashed. */
export function questionOf(numbers: string[]): string {
  return createHash("sha256")
    .update([...numbers].sort().join("."))
    .digest("base64url");
}

/** Takes this session's number out of the list, once. False when none of them is ours and still good. */
async function takeNumber(who: Caller, purpose: Purpose, numbers: string[]): Promise<boolean> {
  const { data, error } = await createSupabaseAdminClient()
    .from("portal_device_nonces")
    .delete()
    .in("nonce", numbers)
    .eq("user_id", who.userId)
    .eq("session_id", who.sessionId)
    .eq("purpose", purpose)
    .gt("expires_at", new Date().toISOString())
    .select("nonce");
  return !error && (data?.length ?? 0) === 1;
}

async function markPassed(who: Caller) {
  const { error } = await createSupabaseAdminClient()
    .from("portal_device_sessions")
    .upsert({ session_id: who.sessionId, user_id: who.userId, confirmed_at: new Date().toISOString() });
  if (error) throw new Error("The device check could not be saved.");
}

const TOO_SLOW = "That took too long. Try again.";
const NOT_ACCEPTED = "The device's answer was not accepted. Try again.";

/** Sets up a device for the caller. Returns null when it worked, otherwise the reason. */
export async function setUpDevice(
  who: Caller,
  response: RegistrationResponseJSON,
  numbers: string[],
  label: string
): Promise<string | null> {
  const state = await deviceState(who);
  if (!state.canSetUp) {
    return state.keys.length >= MOST_DEVICES
      ? "This account has too many devices. Ask the owner to reset them."
      : "This account already has a device. Confirm with it, or ask the owner to unblock you.";
  }
  if (!(await takeNumber(who, "setup", numbers))) return TOO_SLOW;

  let info;
  try {
    const checked = await verifyRegistrationResponse({
      response,
      expectedChallenge: questionOf(numbers),
      expectedOrigin: PORTAL_ORIGIN,
      expectedRPID: portalHost(),
      requireUserVerification: true
    });
    if (!checked.verified) return NOT_ACCEPTED;
    info = checked.registrationInfo;
  } catch {
    return NOT_ACCEPTED;
  }

  const admin = createSupabaseAdminClient();
  const { data: taken, error: readError } = await admin
    .from("portal_device_keys")
    .select("user_id")
    .eq("credential_id", info.credential.id)
    .maybeSingle();
  if (readError) return "The device could not be saved.";
  if (taken && taken.user_id !== who.userId) return "This device is set up for another account.";
  if (!taken) {
    const { error } = await admin.from("portal_device_keys").insert({
      user_id: who.userId,
      credential_id: info.credential.id,
      public_key: Buffer.from(info.credential.publicKey).toString("base64url"),
      counter: info.credential.counter,
      transports: info.credential.transports ?? [],
      label: label.slice(0, 60)
    });
    if (error) return "The device could not be saved.";
  }
  await markPassed(who);
  return null;
}

/** What the portal passes along about a device this app does not know yet (see the top of the file). */
export type KnownElsewhere = { publicKey: string; transports: string[] };

export function readKnownElsewhere(value: unknown): KnownElsewhere | null {
  if (typeof value !== "object" || value === null) return null;
  const { publicKey, transports } = value as { publicKey?: unknown; transports?: unknown };
  if (typeof publicKey !== "string" || !/^[A-Za-z0-9_-]{40,2000}$/.test(publicKey)) return null;
  const list = Array.isArray(transports)
    ? transports.filter((t): t is string => typeof t === "string" && /^[a-z-]{1,20}$/.test(t))
    : [];
  return { publicKey, transports: list.slice(0, 8) };
}

/**
 * Checks the answer of a device: one the caller set up here before, or one set up in another app
 * that this app takes on now (`elsewhere`). Returns null when it passed, otherwise the reason.
 */
export async function confirmDevice(
  who: Caller,
  response: AuthenticationResponseJSON,
  numbers: string[],
  elsewhere: KnownElsewhere | null = null
): Promise<string | null> {
  const admin = createSupabaseAdminClient();
  const credentialId = typeof response?.id === "string" ? response.id : "";
  const { data: stored, error: readError } = await admin
    .from("portal_device_keys")
    .select("id, user_id, public_key, counter, transports")
    .eq("credential_id", credentialId)
    .maybeSingle();
  if (readError) return "The device check could not be read.";
  if (stored && stored.user_id !== who.userId) return "This device is set up for another account.";

  let takeOn = false;
  if (!stored) {
    if (!elsewhere) return "This device is not set up for this account.";
    // A device new to this app: only when a set-up would be accepted from this session.
    if (!(await deviceState(who)).canSetUp) {
      return "This device is not set up for this account. Use one that is, or ask the owner to unblock you.";
    }
    takeOn = true;
  }
  if (!(await takeNumber(who, "confirm", numbers))) return TOO_SLOW;

  const publicKey = stored ? (stored.public_key as string) : elsewhere!.publicKey;
  const transports = stored ? ((stored.transports as string[] | null) ?? []) : elsewhere!.transports;
  let counter: number;
  try {
    const checked = await verifyAuthenticationResponse({
      response,
      expectedChallenge: questionOf(numbers),
      expectedOrigin: PORTAL_ORIGIN,
      expectedRPID: portalHost(),
      requireUserVerification: true,
      credential: {
        id: credentialId,
        publicKey: new Uint8Array(Buffer.from(publicKey, "base64url")),
        counter: stored ? Number(stored.counter) : 0,
        transports: transports as never
      }
    });
    if (!checked.verified) return NOT_ACCEPTED;
    counter = checked.authenticationInfo.newCounter;
  } catch {
    return NOT_ACCEPTED;
  }

  const now = new Date().toISOString();
  if (takeOn) {
    const { error } = await admin.from("portal_device_keys").insert({
      user_id: who.userId,
      credential_id: credentialId,
      public_key: publicKey,
      counter,
      transports,
      label: "",
      last_used_at: now
    });
    if (error) return "The device could not be saved.";
  } else {
    await admin.from("portal_device_keys").update({ counter, last_used_at: now }).eq("id", stored!.id);
  }
  await markPassed(who);
  return null;
}

// ── For the portal's Users page (manager only: the callers check) ───────────────────────────

/** Per account: how many devices are set up, and until when the person is unblocked (or null). */
export async function devicesByAccount(): Promise<
  Map<string, { devices: number; unblockedUntil: string | null }>
> {
  const admin = createSupabaseAdminClient();
  const [keys, passes] = await Promise.all([
    admin.from("portal_device_keys").select("user_id"),
    admin
      .from("portal_device_passes")
      .select("user_id, valid_until")
      .gt("valid_until", new Date().toISOString())
  ]);
  if (keys.error || passes.error) throw new Error("The devices could not be read.");
  const byAccount = new Map<string, { devices: number; unblockedUntil: string | null }>();
  const entry = (id: string) => {
    let found = byAccount.get(id);
    if (!found) byAccount.set(id, (found = { devices: 0, unblockedUntil: null }));
    return found;
  };
  for (const key of keys.data ?? []) entry(key.user_id as string).devices += 1;
  for (const pass of passes.data ?? [])
    entry(pass.user_id as string).unblockedUntil = pass.valid_until as string;
  return byAccount;
}

/** The switch, for the Users page. */
export async function deviceMode(): Promise<DeviceMode> {
  const { data, error } = await createSupabaseAdminClient()
    .from("portal_device_switch")
    .select("mode")
    .maybeSingle();
  if (error) throw new Error("The switch could not be read.");
  return (data?.mode as DeviceMode | undefined) ?? "off";
}

/**
 * "Unblock": until the end of today (midnight in Lebanon) the person gets in with the password
 * alone, and may set up a device again. For someone who forgot their PIN or changed phone.
 */
export async function unblockAccount(userId: string, givenBy: string) {
  const { error } = await createSupabaseAdminClient()
    .from("portal_device_passes")
    .upsert({
      user_id: userId,
      valid_until: startOfDayInZone(addDays(dayKeyInZone(new Date()), 1)).toISOString(),
      given_by: givenBy,
      given_at: new Date().toISOString()
    });
  if (error) throw new Error("The account was not unblocked.");
}

/**
 * "Reset": forgets the person's devices, and the sessions that passed with them (a lost or
 * stolen phone stops counting at once). Their next sign-in sets up a device again.
 */
export async function resetAccountDevices(userId: string) {
  const admin = createSupabaseAdminClient();
  const results = await Promise.all([
    admin.from("portal_device_keys").delete().eq("user_id", userId),
    admin.from("portal_device_sessions").delete().eq("user_id", userId),
    admin.from("portal_device_passes").delete().eq("user_id", userId)
  ]);
  if (results.some((result) => result.error)) throw new Error("The devices were not reset.");
}
