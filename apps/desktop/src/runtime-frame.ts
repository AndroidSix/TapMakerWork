import { createHash } from "node:crypto";
import type { NativeImage } from "electron";

const MAX_CACHE_ENTRIES = 8;
const MAX_CACHE_BYTES = 16 * 1024 * 1024;

type EncodedFrame = { frameId: string; png: Buffer };

export type RuntimeCaptureOptions = {
  projectName?: string;
  projectTitle?: string;
  sourceId?: string;
  orientation?: "portrait" | "landscape";
  viewportWidth?: number;
  viewportHeight?: number;
  allowPermissionPrompt?: boolean;
  knownFrameId?: string;
};

export class RuntimeFrameEncoder {
  private readonly cache = new Map<string, EncodedFrame>();

  encode(key: string, image: Pick<NativeImage, "toBitmap" | "toPNG">, knownFrameId?: string): { frameId: string; png?: Buffer } {
    const frameId = createHash("sha256").update(key).update(image.toBitmap()).digest("hex");
    if (frameId === knownFrameId) return { frameId };

    const cached = this.cache.get(key);
    if (cached?.frameId === frameId) return cached;

    const frame = { frameId, png: image.toPNG() };
    this.cache.delete(key);
    if (frame.png.length <= MAX_CACHE_BYTES) {
      this.cache.set(key, frame);
      let cacheBytes = [...this.cache.values()].reduce((total, item) => total + item.png.length, 0);
      for (const [oldKey, oldFrame] of this.cache) {
        if (this.cache.size <= MAX_CACHE_ENTRIES && cacheBytes <= MAX_CACHE_BYTES) break;
        this.cache.delete(oldKey);
        cacheBytes -= oldFrame.png.length;
      }
    }
    return frame;
  }
}
