import { expect, it, vi } from "vitest";
import { RuntimeFrameEncoder } from "./runtime-frame.js";

it("does not send or re-encode pixels already held by the caller", () => {
  const encoder = new RuntimeFrameEncoder();
  const toBitmap = vi.fn(() => Buffer.from("first frame"));
  const toPNG = vi.fn(() => Buffer.from("png"));
  const image = { toBitmap, toPNG };
  const first = encoder.encode("window:1", image);
  expect(first.png).toEqual(Buffer.from("png"));
  expect(encoder.encode("window:1", image, first.frameId)).toEqual({ frameId: first.frameId });
  expect(encoder.encode("window:1", image)).toBe(first);
  expect(toPNG).toHaveBeenCalledTimes(1);

  toBitmap.mockReturnValue(Buffer.from("second frame"));
  expect(encoder.encode("window:1", image, first.frameId).frameId).not.toBe(first.frameId);
  expect(toPNG).toHaveBeenCalledTimes(2);
});

it("evicts old frames when the encoded byte budget is reached", () => {
  const encoder = new RuntimeFrameEncoder();
  const toPNG = vi.fn(() => Buffer.alloc(6 * 1024 * 1024));
  const image = { toBitmap: () => Buffer.from("pixels"), toPNG };
  for (const key of ["a", "b", "c", "a"]) encoder.encode(key, image);
  expect(toPNG).toHaveBeenCalledTimes(4);
});
