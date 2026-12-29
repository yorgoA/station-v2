import type { RegistrationResponseJSON } from "@simplewebauthn/server";
import { readNumbers, setUpDevice } from "../../../../../lib/device-check";
import { portalCaller, preflight, problem, reply } from "../../../../../lib/portal-api";

// Sets up a device for the person signed in (see ../route.ts and lib/device-check.ts).
// Accepted for a first device, from a session that already passed, or after the owner's
// "Unblock"; refused otherwise, so a stolen password alone cannot add a device.

export const OPTIONS = preflight;

export async function POST(request: Request) {
  const who = await portalCaller(request);
  if ("refusal" in who) return who.refusal;

  let body: { response?: unknown; numbers?: unknown; label?: unknown };
  try {
    body = await request.json();
  } catch {
    return reply(request, { error: "The request could not be read." }, 400);
  }
  const numbers = readNumbers(body.numbers);
  if (!numbers || typeof body.response !== "object" || body.response === null) {
    return reply(request, { error: "The request could not be read." }, 400);
  }

  try {
    const refused = await setUpDevice(
      who.person,
      body.response as RegistrationResponseJSON,
      numbers,
      typeof body.label === "string" ? body.label : ""
    );
    return refused ? reply(request, { error: refused }, 400) : reply(request, { ok: true });
  } catch (error) {
    return reply(request, { error: problem(error, "The device was not set up.") }, 500);
  }
}
