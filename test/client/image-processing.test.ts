import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  decodeImage,
  processImage,
  processFiles,
} from "../../src/client/image-processing.js";

const bitmapCalls: Array<{ opts?: ImageBitmapOptions }> = [];
let blobSizeForQuality: (quality: number, edge: number) => number;

class FakeOffscreenCanvas {
  width: number;
  height: number;
  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
  }
  getContext() {
    return { drawImage: () => {} };
  }
  async convertToBlob(opts: { type: string; quality: number }) {
    const size = blobSizeForQuality(opts.quality, Math.max(this.width, this.height));
    return new Blob([new Uint8Array(size)], { type: opts.type });
  }
}

beforeEach(() => {
  bitmapCalls.length = 0;
  blobSizeForQuality = () => 1000;
  (globalThis as any).createImageBitmap = vi.fn(
    async (_blob: Blob, opts?: ImageBitmapOptions) => {
      bitmapCalls.push({ opts });
      return {
        width: 4000,
        height: 2000,
        close: vi.fn(),
      } as unknown as ImageBitmap;
    },
  );
  (globalThis as any).OffscreenCanvas = FakeOffscreenCanvas;
});

afterEach(() => {
  delete (globalThis as any).createImageBitmap;
  delete (globalThis as any).OffscreenCanvas;
  vi.restoreAllMocks();
});

function file(name = "photo.PNG", type = "image/png"): File {
  return new File([new Uint8Array(10)], name, { type });
}

describe("decodeImage", () => {
  it("calls createImageBitmap with imageOrientation 'from-image'", async () => {
    await decodeImage(file());
    expect(bitmapCalls.length).toBe(1);
    expect(bitmapCalls[0]?.opts?.imageOrientation).toBe("from-image");
  });
});

describe("processImage", () => {
  it("downscales to the max edge and encodes JPEG", async () => {
    const result = await processImage(file(), { maxEdge: 1600 });
    // 4000x2000 fit within 1600 max edge -> 1600x800.
    expect(result.width).toBe(1600);
    expect(result.height).toBe(800);
    expect(result.blob.type).toBe("image/jpeg");
    expect(result.name).toBe("photo.jpg");
  });
});

describe("processFiles", () => {
  it("returns processed images when within budget", async () => {
    blobSizeForQuality = () => 100_000;
    const out = await processFiles([file("a.png"), file("b.png")], 4_000_000);
    expect(out.length).toBe(2);
  });

  it("reduces quality to satisfy the aggregate budget", async () => {
    // Large at q>=0.6, small enough at q<=0.5.
    blobSizeForQuality = (quality) => (quality <= 0.5 ? 100_000 : 5_000_000);
    const out = await processFiles([file("a.png")], 1_000_000);
    expect(out[0]!.bytes).toBe(100_000);
  });

  it("throws when the budget cannot be met after compression", async () => {
    blobSizeForQuality = () => 9_000_000;
    await expect(processFiles([file("a.png")], 1_000_000)).rejects.toThrow(
      /exceed the total size limit/,
    );
  });

  it("throws when more than 5 files are supplied", async () => {
    const files = Array.from({ length: 6 }, (_, i) => file(`f${i}.png`));
    await expect(processFiles(files)).rejects.toThrow(/at most 5/);
  });
});
