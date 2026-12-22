import { randomUUID } from "node:crypto";
import sharp from "sharp";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  METER_PHOTO_BUCKET,
  METER_PHOTO_MAX_EDGE,
  METER_PHOTO_QUALITY,
  METER_PHOTO_TARGET_BYTES,
  meterPhotoPath,
  meterPhotoRef
} from "./meter-photos";

/**
 * Server side of the meter photos: checks that what was sent really is a
 * photo, makes sure it is small, and keeps it in the private bucket.
 */

/** The file sent is not a usable photo. The message is safe to show to the person. */
export class MeterPhotoRejectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MeterPhotoRejectedError";
  }
}

type StorageClient = Pick<SupabaseClient, "storage">;

/**
 * The phone normally sends a photo that is already small: it is kept untouched,
 * so it is not compressed twice. Anything else (a client that did not shrink,
 * a PNG, a sideways photo, a photo carrying location details) is redone here.
 */
export async function normalizeMeterPhoto(input: Buffer): Promise<Buffer> {
  let metadata: sharp.Metadata;
  try {
    metadata = await sharp(input, { failOn: "none" }).metadata();
  } catch {
    throw new MeterPhotoRejectedError("This file is not a photo.");
  }
  const { format, width, height, orientation } = metadata;
  if (!format || !width || !height || format === "svg") {
    throw new MeterPhotoRejectedError("This file is not a photo.");
  }

  const alreadyFine =
    format === "jpeg" &&
    Math.max(width, height) <= METER_PHOTO_MAX_EDGE &&
    input.length <= METER_PHOTO_TARGET_BYTES * 2 &&
    (orientation === undefined || orientation === 1) &&
    !metadata.exif;
  if (alreadyFine) return input;

  try {
    return await sharp(input, { failOn: "none" })
      .rotate() // turned upright from the camera's own note, which is then dropped with the rest
      .resize(METER_PHOTO_MAX_EDGE, METER_PHOTO_MAX_EDGE, { fit: "inside", withoutEnlargement: true })
      .flatten({ background: "#ffffff" })
      .jpeg({ quality: Math.round(METER_PHOTO_QUALITY * 100), mozjpeg: true })
      .toBuffer();
  } catch {
    throw new MeterPhotoRejectedError("This photo could not be read. Take it again as a JPEG.");
  }
}

function isMissingBucket(error: { message?: string } | null): boolean {
  return /bucket not found/i.test(error?.message ?? "");
}

/**
 * Saves one photo and returns the address to keep on the reading. Every photo
 * gets a new name, so a saved address always shows the same picture.
 */
export async function saveMeterPhoto(
  supabase: StorageClient,
  input: { monthKey: string; regionCode: string; bytes: Buffer }
): Promise<{ ref: string; sizeBytes: number }> {
  const bytes = await normalizeMeterPhoto(input.bytes);
  const path = meterPhotoPath(input.monthKey, input.regionCode, randomUUID());
  const upload = () =>
    supabase.storage.from(METER_PHOTO_BUCKET).upload(path, bytes, {
      contentType: "image/jpeg",
      cacheControl: "31536000",
      upsert: false
    });

  let { error } = await upload();
  if (isMissingBucket(error)) {
    // First photo ever on this project: the private bucket is created on the spot.
    const created = await supabase.storage.createBucket(METER_PHOTO_BUCKET, {
      public: false,
      fileSizeLimit: METER_PHOTO_TARGET_BYTES * 4,
      allowedMimeTypes: ["image/jpeg"]
    });
    if (created.error && !/already exists/i.test(created.error.message)) {
      throw new Error(`Creating the meter photo bucket failed: ${created.error.message}`);
    }
    ({ error } = await upload());
  }
  if (error) throw new Error(`Saving a meter photo failed: ${error.message}`);
  return { ref: meterPhotoRef(path), sizeBytes: bytes.length };
}

/** The photo's bytes, or null when no photo is stored at that path. */
export async function readMeterPhoto(supabase: StorageClient, path: string): Promise<ArrayBuffer | null> {
  const { data, error } = await supabase.storage.from(METER_PHOTO_BUCKET).download(path);
  if (error || !data) {
    const message = error?.message ?? "";
    if (!error || /not found|does not exist|404|400/i.test(message) || message === "{}") return null;
    throw new Error(`Reading a meter photo failed: ${message}`);
  }
  return data.arrayBuffer();
}
