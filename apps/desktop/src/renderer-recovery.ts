import type { RenderProcessGoneDetails } from "electron";

const RECOVERY_COOLDOWN_MS = 60_000;

type RendererRecoveryOptions = {
  canRecover: () => boolean;
  reload: () => Promise<void>;
  showFailure: () => Promise<void>;
  log: (message: string) => void;
};

export function createRendererRecovery({ canRecover, reload, showFailure, log }: RendererRecoveryOptions) {
  let nextReloadAt = 0;
  let recovering = false;

  return async ({ reason, exitCode }: RenderProcessGoneDetails): Promise<void> => {
    if (reason === "clean-exit" || !canRecover()) return;
    log(`main renderer gone: reason=${reason} exitCode=${exitCode}`);
    if (recovering) return;

    recovering = true;
    try {
      if (performance.now() >= nextReloadAt) {
        nextReloadAt = performance.now() + RECOVERY_COOLDOWN_MS;
        try {
          await reload();
          log("main renderer reloaded");
          return;
        } catch (error) {
          log("main renderer reload failed: " + String(error));
        }
      }
      if (canRecover()) await showFailure();
    } catch (error) {
      log("main renderer recovery prompt failed: " + String(error));
    } finally {
      recovering = false;
    }
  };
}
