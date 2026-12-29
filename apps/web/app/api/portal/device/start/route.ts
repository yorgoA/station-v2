import { newNumber } from "../../../../../lib/device-check";
import { portalCaller, preflight, reply } from "../../../../../lib/portal-api";

// A one-time number for the session of the person signed in: this app's part of the question
// the device will answer (see ../route.ts and lib/device-check.ts). Good for two minutes,
// for one try.

export const OPTIONS = preflight;

export async function POST(request: Request) {
  const who = await portalCaller(request);
  if ("refusal" in who) return who.refusal;

  let body: { purpose?: unknown };
  try {
    body = await request.json();
  } catch {
    return reply(request, { error: "The request could not be read." }, 400);
  }
  if (body.purpose !== "setup" && body.purpose !== "confirm") {
    return reply(request, { error: "The request could not be read." }, 400);
  }

  try {
    return reply(request, { number: await newNumber(who.person, body.purpose) });
  } catch {
    return reply(request, { error: "The device check could not start." }, 500);
  }
}
