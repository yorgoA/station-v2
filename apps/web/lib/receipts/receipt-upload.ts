/**
 * Receipt uploads: Vercel Blob only (BLOB_READ_WRITE_TOKEN required).
 * Images are optimized in optimizeReceiptImageBuffer before upload.
 */

import { createHash } from "node:crypto";
import { put } from "@vercel/blob";
import { optimizeReceiptImageBuffer } from "./receipt-image";

export interface UploadReceiptResult {
  pathname: string;
  url: string;
  downloadUrl?: string;
}

export async function uploadReceiptImage(
  buffer: Buffer,
  inputMimeType: string
): Promise<UploadReceiptResult> {
  const { buffer: out, mimeType, ext } = await optimizeReceiptImageBuffer(buffer, inputMimeType);
  // Named after the photo itself: the same photo always gets the same address, so a
  // photo sent again is stored once and can be recognised (see reused-receipt.ts).
  const fingerprint = createHash("sha256").update(buffer).digest("hex");
  const filename = `receipts/${fingerprint}.${ext}`;

  const blobToken = process.env.BLOB_READ_WRITE_TOKEN?.trim();
  if (!blobToken) {
    throw new Error(
      "Receipt uploads require BLOB_READ_WRITE_TOKEN (Vercel Blob). Add it in .env.local or Vercel -> Environment Variables."
    );
  }

  const blob = await put(filename, out, {
    access: "public",
    token: blobToken,
    contentType: mimeType,
    allowOverwrite: true
  });

  return {
    pathname: blob.pathname,
    url: blob.url,
    downloadUrl: blob.downloadUrl
  };
}
