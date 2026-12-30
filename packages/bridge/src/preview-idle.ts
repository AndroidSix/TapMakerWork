import fs from "node:fs";
import path from "node:path";
import type { LocalPreviewStatus } from "./runtime-file-channel.js";

export interface IdlePreviewSession {
  projectRoot: string;
  sessionId: string;
  runtimePid: number;
}

export function singlePlayerAllowsIdleStop(root: string): boolean {
  try {
    const config = path.join(root, ".project");
    const settings = JSON.parse(fs.readFileSync(path.join(config, "settings.json"), "utf8"));
    const project = JSON.parse(fs.readFileSync(path.join(config, "project.json"), "utf8"));
    return settings?.["@runtime"]?.multiplayer?.enabled === false && !project?.["entry@server"];
  } catch {
    // Missing or unreadable project settings are not proof of a single-player session.
    return false;
  }
}

export function idlePreviewSession(projectRoot: string, status: LocalPreviewStatus): IdlePreviewSession | undefined {
  if (status.process_alive !== true || !status.session_id || !Number.isSafeInteger(status.runtime_pid) || (status.runtime_pid ?? 0) <= 0) return;
  return { projectRoot, sessionId: status.session_id, runtimePid: status.runtime_pid! };
}

export function isSameIdlePreview(left: IdlePreviewSession | undefined, right: IdlePreviewSession | undefined): boolean {
  return Boolean(left && right && left.projectRoot === right.projectRoot && left.sessionId === right.sessionId && left.runtimePid === right.runtimePid);
}
