import { parseMeterPhotoRef } from "./meter-photos";

/**
 * Sends ONE meter photo from the browser and returns the address to keep on
 * the reading. A dropped connection, a busy server or the request limit is
 * tried again a few times; an answer that says the photo itself is wrong is
 * not, because sending the same photo again would not help.
 */

const ATTEMPTS = 4;
const RETRY_DELAYS_MS = [2000, 5000, 10000];
const LONGEST_WAIT_MS = 60_000;

type UploadDeps = {
  fetch: typeof fetch;
  wait: (ms: number) => Promise<void>;
};

const browserDeps: UploadDeps = {
  fetch: (input, init) => fetch(input, init),
  wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms))
};

async function readError(response: Response): Promise<string | null> {
  try {
    const payload = (await response.json()) as { error?: unknown };
    return typeof payload.error === "string" && payload.error ? payload.error : null;
  } catch {
    return null;
  }
}

export async function uploadMeterPhoto(
  input: { monthKey: string; regionCode: string; photo: Blob },
  deps: UploadDeps = browserDeps
): Promise<string> {
  let lastMessage = "No connection. The photo is kept on this device.";
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    let waitMs = RETRY_DELAYS_MS[attempt] ?? RETRY_DELAYS_MS[RETRY_DELAYS_MS.length - 1];
    let response: Response | null = null;
    try {
      const form = new FormData();
      form.append("month", input.monthKey);
      form.append("region", input.regionCode);
      form.append("file", input.photo, "meter.jpg");
      response = await deps.fetch("/api/billing/meter-photos", { method: "POST", body: form });
    } catch {
      lastMessage = "No connection. The photo is kept on this device.";
    }

    if (response?.ok) {
      const payload = (await response.json().catch(() => null)) as { ref?: unknown } | null;
      if (typeof payload?.ref === "string" && parseMeterPhotoRef(payload.ref)) return payload.ref;
      lastMessage = "The server gave an unexpected answer.";
    } else if (response) {
      const message = await readError(response);
      if (response.status === 429) {
        // Too many requests in a minute: the server says how long to wait.
        const seconds = Number(response.headers.get("Retry-After"));
        if (Number.isFinite(seconds) && seconds > 0) waitMs = Math.min(seconds * 1000, LONGEST_WAIT_MS);
        lastMessage = "The server is busy. Try again in a minute.";
      } else if (response.status >= 500) {
        lastMessage = message ?? "The server could not save the photo.";
      } else {
        throw new Error(message ?? "The photo was refused.");
      }
    }

    if (attempt < ATTEMPTS - 1) await deps.wait(waitMs);
  }
  throw new Error(lastMessage);
}
