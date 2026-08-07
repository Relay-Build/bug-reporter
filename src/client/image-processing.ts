/**
 * Manual image processing: decode (applying EXIF orientation), downscale, and
 * JPEG-encode attachments, reducing quality/size iteratively to satisfy the
 * aggregate attachment budget. No html2canvas, no automatic capture.
 */

import { LIMITS } from "../shared/types.js";

export type ProcessedImage = {
  /** Original file name with the extension normalized to .jpg. */
  name: string;
  blob: Blob;
  bytes: number;
  width: number;
  height: number;
};

export type ProcessOptions = {
  maxEdge?: number;
  initialQuality?: number;
};

export type DecodedImage = {
  source: CanvasImageSource;
  width: number;
  height: number;
  /** Release any resources held by the decoded source. */
  close: () => void;
};

function supportsImageBitmap(): boolean {
  return typeof createImageBitmap === "function";
}

/**
 * Decode a file into a drawable source, applying EXIF orientation when the
 * `imageOrientation: "from-image"` overload is supported. Falls back to an
 * <img> element decode. Throws when the format cannot be decoded.
 */
export async function decodeImage(file: Blob): Promise<DecodedImage> {
  if (supportsImageBitmap()) {
    try {
      const bitmap = await createImageBitmap(file, {
        imageOrientation: "from-image",
      });
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        close: () => bitmap.close?.(),
      };
    } catch {
      // fall through to <img> decode
    }
  }

  const url = URL.createObjectURL(file);
  try {
    const img = await loadImageElement(url);
    return {
      source: img,
      width: img.naturalWidth,
      height: img.naturalHeight,
      close: () => {},
    };
  } catch (err) {
    URL.revokeObjectURL(url);
    throw err;
  }
}

function loadImageElement(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("could not decode image"));
    img.src = url;
  });
}

function fitWithin(
  width: number,
  height: number,
  maxEdge: number,
): { width: number; height: number } {
  const longest = Math.max(width, height);
  if (longest <= maxEdge) return { width, height };
  const scale = maxEdge / longest;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

type Canvas2D = {
  drawImage: (
    image: CanvasImageSource,
    dx: number,
    dy: number,
    dw: number,
    dh: number,
  ) => void;
};

/** Create a drawing canvas. OffscreenCanvas is preferred when available. */
function makeCanvas(
  width: number,
  height: number,
): { ctx: Canvas2D; toBlob: (quality: number) => Promise<Blob> } {
  if (typeof OffscreenCanvas === "function") {
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("no 2d context");
    return {
      ctx: ctx as unknown as Canvas2D,
      toBlob: (quality) =>
        canvas.convertToBlob({ type: "image/jpeg", quality }),
    };
  }
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("no 2d context");
  return {
    ctx: ctx as unknown as Canvas2D,
    toBlob: (quality) =>
      new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(
          (blob) =>
            blob ? resolve(blob) : reject(new Error("encode failed")),
          "image/jpeg",
          quality,
        );
      }),
  };
}

function renameToJpg(name: string): string {
  const base = name.replace(/\.[^./\\]+$/, "");
  return `${base || "attachment"}.jpg`;
}

/**
 * Process a single image to a downscaled JPEG at the given quality/edge.
 * Does not enforce the aggregate budget; {@link processFiles} does that.
 */
export async function processImage(
  file: File,
  options: ProcessOptions = {},
): Promise<ProcessedImage> {
  const maxEdge = options.maxEdge ?? LIMITS.MAX_IMAGE_EDGE_PX;
  const quality = options.initialQuality ?? LIMITS.INITIAL_JPEG_QUALITY;

  const decoded = await decodeImage(file);
  try {
    const target = fitWithin(decoded.width, decoded.height, maxEdge);
    const { ctx, toBlob } = makeCanvas(target.width, target.height);
    ctx.drawImage(decoded.source, 0, 0, target.width, target.height);
    const blob = await toBlob(quality);
    return {
      name: renameToJpg(file.name),
      blob,
      bytes: blob.size,
      width: target.width,
      height: target.height,
    };
  } finally {
    decoded.close();
  }
}

/**
 * Process multiple files, then iteratively reduce quality (and, if needed,
 * dimensions) until the total stays within the aggregate attachment budget.
 * Throws when the budget cannot be met.
 */
export async function processFiles(
  files: File[],
  budgetBytes: number = LIMITS.ATTACHMENT_BUDGET_BYTES,
): Promise<ProcessedImage[]> {
  if (files.length > LIMITS.MAX_FILES) {
    throw new Error(`at most ${LIMITS.MAX_FILES} attachments are allowed`);
  }

  const edgeSteps = [LIMITS.MAX_IMAGE_EDGE_PX, 1280, 1024, 800, 640];
  const qualitySteps = [0.8, 0.7, 0.6, 0.5, 0.4];

  for (const maxEdge of edgeSteps) {
    for (const quality of qualitySteps) {
      const processed = await Promise.all(
        files.map((f) => processImage(f, { maxEdge, initialQuality: quality })),
      );
      const total = processed.reduce((sum, p) => sum + p.bytes, 0);
      if (total <= budgetBytes) {
        return processed;
      }
    }
  }

  throw new Error(
    "attachments exceed the total size limit after compression",
  );
}
