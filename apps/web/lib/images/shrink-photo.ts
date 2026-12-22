/**
 * Shrinks a photo in the browser before it is kept, sent or saved: a phone
 * photo is several megabytes, far more than is needed to read a meter or a
 * receipt. The result is a JPEG, turned the right way up, with no location or
 * camera details inside.
 *
 * Browser only (it needs an <img> and a <canvas>).
 */

export type ShrinkPhotoOptions = {
  /** Longest side of the result, in pixels. */
  maxEdge: number;
  /** JPEG quality to start from, 0 to 1. */
  quality: number;
  /** Above this size a lighter JPEG is tried. A target, not a hard limit. */
  targetBytes: number;
};

export type ShrunkPhoto = {
  blob: Blob;
  width: number;
  height: number;
};

/** The file is not a picture this browser can open (for example a HEIC file on a computer). */
export class PhotoUnreadableError extends Error {
  constructor() {
    super("This file could not be opened as a photo. Choose a JPEG or PNG photo.");
    this.name = "PhotoUnreadableError";
  }
}

/** Quality is lowered in these steps, never below the last one, while the photo is above the target size. */
const QUALITY_STEPS = [0.6, 0.5];

/** The size to draw at: never enlarged, longest side at most `maxEdge`, proportions kept. */
export function fitWithin(width: number, height: number, maxEdge: number): { width: number; height: number } {
  const longest = Math.max(width, height);
  if (longest <= maxEdge) return { width, height };
  const scale = maxEdge / longest;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale))
  };
}

function loadImage(source: Blob): Promise<{ image: HTMLImageElement; release: () => void }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(source);
    const image = new Image();
    const release = () => URL.revokeObjectURL(url);
    image.onload = () => resolve({ image, release });
    image.onerror = () => {
      release();
      reject(new PhotoUnreadableError());
    };
    image.src = url;
  });
}

function toJpeg(canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
}

export async function shrinkPhoto(source: Blob, options: ShrinkPhotoOptions): Promise<ShrunkPhoto> {
  const { image, release } = await loadImage(source);
  try {
    // An <img> is already turned the way the camera was held, so its natural
    // size is the upright size and drawing it keeps the photo upright.
    const naturalWidth = image.naturalWidth;
    const naturalHeight = image.naturalHeight;
    if (!naturalWidth || !naturalHeight) throw new PhotoUnreadableError();

    const size = fitWithin(naturalWidth, naturalHeight, options.maxEdge);

    // Already a small enough JPEG (a photo shrunk earlier and sent again): keep
    // it as it is rather than compressing it a second time.
    if (
      source.type === "image/jpeg" &&
      size.width === naturalWidth &&
      size.height === naturalHeight &&
      source.size <= options.targetBytes
    ) {
      return { blob: source, width: naturalWidth, height: naturalHeight };
    }

    // Drawn straight at the final size: the canvas never holds the full photo,
    // which matters on phones (a 48-megapixel canvas is refused by iOS).
    const canvas = document.createElement("canvas");
    canvas.width = size.width;
    canvas.height = size.height;
    const context = canvas.getContext("2d");
    if (!context) throw new PhotoUnreadableError();
    context.fillStyle = "#ffffff"; // a see-through PNG would otherwise turn black as a JPEG
    context.fillRect(0, 0, size.width, size.height);
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    context.drawImage(image, 0, 0, size.width, size.height);

    let blob = await toJpeg(canvas, options.quality);
    for (const quality of QUALITY_STEPS) {
      if (!blob || blob.size <= options.targetBytes || quality >= options.quality) continue;
      blob = (await toJpeg(canvas, quality)) ?? blob;
    }
    canvas.width = 0; // gives the memory back at once on phones
    canvas.height = 0;
    if (!blob || blob.size === 0) throw new PhotoUnreadableError();
    return { blob, width: size.width, height: size.height };
  } finally {
    release();
  }
}

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(reader.error ?? new Error("Failed to read the photo."));
    reader.readAsDataURL(blob);
  });
}

/** The reverse of blobToDataUrl, for a photo kept on the device as text. */
export function dataUrlToBlob(dataUrl: string): Blob {
  const comma = dataUrl.indexOf(",");
  const header = comma >= 0 ? dataUrl.slice(0, comma) : "";
  const type = /^data:([^;,]+)/.exec(header)?.[1] ?? "application/octet-stream";
  const body = comma >= 0 ? dataUrl.slice(comma + 1) : "";
  if (!header.includes(";base64")) return new Blob([decodeURIComponent(body)], { type });
  const binary = atob(body);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return new Blob([bytes], { type });
}
