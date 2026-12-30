export const PREVIEW_IDLE_SECONDS = 30 * 60;
export const PREVIEW_IDLE_GRACE_MS = 2 * 60_000;

export interface IdlePreview {
  projectRoot: string;
  sessionId: string;
  runtimePid: number;
}

export class PreviewIdlePolicy {
  private readonly warnedAt = new Map<string, number | null>();

  reset(): void {
    this.warnedAt.clear();
  }

  private key(session: IdlePreview): string {
    return JSON.stringify([session.projectRoot, session.sessionId, session.runtimePid]);
  }

  warningShown(session: IdlePreview, now: number): void {
    const key = this.key(session);
    if (this.warnedAt.get(key) === null) this.warnedAt.set(key, now);
  }

  decide(sessions: IdlePreview[], foregroundPid: number, now: number): { warn: IdlePreview[]; stop: IdlePreview[] } {
    const warn: IdlePreview[] = [];
    const stop: IdlePreview[] = [];
    const active = new Set<string>();
    for (const session of sessions) {
      if (!foregroundPid || session.runtimePid === foregroundPid) continue;
      const key = this.key(session);
      active.add(key);
      const first = this.warnedAt.get(key);
      if (first === undefined || (first !== null && first > now)) {
        this.warnedAt.set(key, null);
        warn.push(session);
      } else if (first !== null && now - first >= PREVIEW_IDLE_GRACE_MS) {
        stop.push(session);
        // Don't retry a failed stop every tick. Real user activity resets the policy.
        this.warnedAt.set(key, null);
      }
    }
    for (const key of this.warnedAt.keys()) if (!active.has(key)) this.warnedAt.delete(key);
    return { warn, stop };
  }
}
