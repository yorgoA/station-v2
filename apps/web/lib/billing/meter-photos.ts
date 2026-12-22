/**
 * Meter photos are files in a private Supabase Storage bucket. A reading keeps
 * the photo's address, never the picture itself:
 *
 *   /photos/meter/<month>/<region>/<id>.jpg
 *
 * That address is also the URL the app serves the photo from (see
 * app/photos/meter), so every screen can use it directly as an image source.
 * Readings saved before this existed hold the picture inline ("data:image/...")
 * and stay as they are.
 */
export const METER_PHOTO_BUCKET = "meter-photos";
export const METER_PHOTO_URL_PREFIX = "/photos/meter/";

/** Longest side of a stored photo, in pixels: enough to read the digits of a meter. */
export const METER_PHOTO_MAX_EDGE = 1280;
/** JPEG quality the phone aims for (0 to 1). */
export const METER_PHOTO_QUALITY = 0.72;
/** A shrunk photo is normally well under this; above it the phone tries a lighter JPEG. */
export const METER_PHOTO_TARGET_BYTES = 220 * 1024;
/** The server refuses anything bigger: a photo this size was not shrunk at all. */
export const METER_PHOTO_UPLOAD_LIMIT_BYTES = 3 * 1024 * 1024;

const MONTH_KEY = /^\d{4}-(0[1-9]|1[0-2])$/;
const REGION_CODE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const PHOTO_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type MeterPhotoLocation = {
  /** Path inside the bucket: <month>/<region>/<id>.jpg */
  path: string;
  monthKey: string;
  regionCode: string;
};

export function isMonthKey(value: unknown): value is string {
  return typeof value === "string" && MONTH_KEY.test(value);
}

export function isRegionCode(value: unknown): value is string {
  return typeof value === "string" && REGION_CODE.test(value);
}

/** The address saved on a reading for a photo stored at `path`. */
export function meterPhotoRef(path: string): string {
  return `${METER_PHOTO_URL_PREFIX}${path}`;
}

/** Where a new photo goes. `photoId` must be a UUID. */
export function meterPhotoPath(monthKey: string, regionCode: string, photoId: string): string {
  return `${monthKey}/${regionCode}/${photoId}.jpg`;
}

/** Reads a bucket path. Null unless it has exactly the shape this app writes. */
export function parseMeterPhotoPath(path: unknown): MeterPhotoLocation | null {
  if (typeof path !== "string") return null;
  const parts = path.split("/");
  if (parts.length !== 3) return null;
  const [monthKey, regionCode, file] = parts;
  if (!isMonthKey(monthKey) || !isRegionCode(regionCode)) return null;
  if (!file.endsWith(".jpg") || !PHOTO_ID.test(file.slice(0, -".jpg".length))) return null;
  return { path, monthKey, regionCode };
}

/** Reads the address saved on a reading. Null for anything that is not a stored meter photo. */
export function parseMeterPhotoRef(value: unknown): MeterPhotoLocation | null {
  if (typeof value !== "string" || !value.startsWith(METER_PHOTO_URL_PREFIX)) return null;
  return parseMeterPhotoPath(value.slice(METER_PHOTO_URL_PREFIX.length));
}
