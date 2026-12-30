import { expect, it } from "vitest";
import { PREVIEW_IDLE_GRACE_MS, PreviewIdlePolicy } from "./preview-idle.js";

const a = { projectRoot: "/a", sessionId: "run-1", runtimePid: 10 };
const b = { projectRoot: "/b", sessionId: "run-2", runtimePid: 20 };

it("never stops the foreground or unknown foreground, and waits for the grace period", () => {
  const policy = new PreviewIdlePolicy();
  expect(policy.decide([a, b], 0, 0)).toEqual({ warn: [], stop: [] });
  expect(policy.decide([a, b], 10, 0)).toEqual({ warn: [b], stop: [] });
  policy.warningShown(b, 0);
  expect(policy.decide([a, b], 10, PREVIEW_IDLE_GRACE_MS - 1).stop).toEqual([]);
  expect(policy.decide([a, b], 10, PREVIEW_IDLE_GRACE_MS).stop).toEqual([b]);
  expect(policy.decide([a, b], 10, PREVIEW_IDLE_GRACE_MS * 2).stop).toEqual([]);
});

it("never stops without confirmation that the OS displayed the warning", () => {
  const policy = new PreviewIdlePolicy();
  expect(policy.decide([a], 20, 0).warn).toEqual([a]);
  expect(policy.decide([a], 20, PREVIEW_IDLE_GRACE_MS * 2)).toEqual({ warn: [], stop: [] });
});

it("starts a new grace period after activity or when the session changes", () => {
  const policy = new PreviewIdlePolicy();
  policy.decide([a], 20, 0);
  policy.reset();
  expect(policy.decide([a], 20, PREVIEW_IDLE_GRACE_MS).warn).toEqual([a]);
  const restarted = { ...a, sessionId: "fresh", runtimePid: 11 };
  expect(policy.decide([restarted], 20, PREVIEW_IDLE_GRACE_MS * 2)).toEqual({ warn: [restarted], stop: [] });
});
