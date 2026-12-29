import type { AuthenticationResponseJSON } from "@simplewebauthn/server";
import { confirmDevice, readKnownElsewhere, readNumbers } from "../../../../../lib/device-check";
import { portalCaller, preflight, problem, reply } from "../../../../../lib/portal-api";

// Checks the answer of a device the person signed in set up before; when it is right, their
// session has passed (see ../route.ts and lib/device-check.ts). `key` comes along for a
// device set up in another app that this app does not know yet.

export const OPTIONS = preflight;

export async function POST(request: Request) {
  const who = await portalCaller(request);
  if ("refusal" in who) return who.refusal;

  let body: { response?: unknown; numbers?: unknown; key?: unknown };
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
    const refused = await confirmDevice(
      who.person,
      body.response as AuthenticationResponseJSON,
      numbers,
      readKnownElsewhere(body.key)
    );
    return refused ? reply(request, { error: refused }, 400) : reply(request, { ok: true });
  } catch (error) {
    return reply(request, { error: problem(error, "The device was not checked.") }, 500);
  }
}
