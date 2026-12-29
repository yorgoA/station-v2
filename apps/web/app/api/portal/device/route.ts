import { deviceState } from "../../../../lib/device-check";
import { portalCaller, preflight, reply } from "../../../../lib/portal-api";

// The device check: after the password, the person's own phone or computer answers once (Face
// ID, fingerprint, or the computer's PIN). The portal asks for it; this app checks the answer
// by itself. How it works: lib/device-check.ts.
//
//   GET            where the person signed in stands: { mode, required, passed, unblocked, keys, canSetUp }
//   POST start     a one-time number for this session: { purpose: "setup" | "confirm" } -> { number }
//   POST setup     sets up a device: { response, numbers, label } (start/, setup/, confirm/ are
//   POST confirm   checks a device set up before: { response, numbers, key? }  in their own folders)
//
// Only from a page of the portal, with the person's own session. For anyone signed in: these
// doors are how a session passes, so they cannot ask for a session that passed.

export const OPTIONS = preflight;

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const who = await portalCaller(request);
  if ("refusal" in who) return who.refusal;
  try {
    return reply(request, await deviceState(who.person));
  } catch {
    return reply(request, { error: "The device check could not be read." }, 500);
  }
}
