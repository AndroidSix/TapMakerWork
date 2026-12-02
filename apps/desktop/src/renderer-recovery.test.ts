import { expect, it, vi } from "vitest";
import { createRendererRecovery } from "./renderer-recovery.js";

function setup() {
  const options = {
    canRecover: vi.fn(() => true),
    reload: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
    showFailure: vi.fn(async () => undefined),
    log: vi.fn()
  };
  return { ...options, recover: createRendererRecovery(options) };
}

const oom = { reason: "oom", exitCode: 9 } as const;

it("reloads after a renderer crash and stops automatically retrying during a crash loop", async () => {
  const { recover, reload, showFailure, log } = setup();
  await recover(oom);
  expect(reload).toHaveBeenCalledTimes(1);
  expect(showFailure).not.toHaveBeenCalled();
  expect(log).toHaveBeenCalledWith(expect.stringContaining("oom"));

  await recover(oom);
  expect(reload).toHaveBeenCalledTimes(1);
  expect(showFailure).toHaveBeenCalledTimes(1);
});

it("shows the fallback when the reload fails, but not while the app is closing", async () => {
  const { canRecover, recover, reload, showFailure } = setup();
  reload.mockRejectedValueOnce(new Error("failed to load"));
  await recover(oom);
  expect(showFailure).toHaveBeenCalledTimes(1);

  canRecover.mockReturnValue(false);
  await recover(oom);
  expect(showFailure).toHaveBeenCalledTimes(1);
});
