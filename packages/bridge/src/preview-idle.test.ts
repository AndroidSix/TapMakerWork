import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { idlePreviewSession, isSameIdlePreview, singlePlayerAllowsIdleStop } from "./preview-idle.js";

it("only permits explicitly single-player projects without a server entry", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tmw-idle-"));
  try {
    const config = path.join(root, ".project");
    fs.mkdirSync(config);
    const project = path.join(config, "project.json");
    const settings = path.join(config, "settings.json");
    fs.writeFileSync(project, "{}");
    expect(singlePlayerAllowsIdleStop(root)).toBe(false);
    fs.writeFileSync(settings, '{"@runtime":{"multiplayer":{"enabled":true}}}');
    expect(singlePlayerAllowsIdleStop(root)).toBe(false);
    fs.writeFileSync(settings, '{"@runtime":{"multiplayer":{"enabled":false}}}');
    expect(singlePlayerAllowsIdleStop(root)).toBe(true);
    fs.writeFileSync(project, '{"entry@server":"server.lua"}');
    expect(singlePlayerAllowsIdleStop(root)).toBe(false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it("rejects missing PIDs and refuses to match a restarted Runtime", () => {
  const initial = { state: "running", process_alive: true, session_id: "1", runtime_pid: 123 };
  const owner = idlePreviewSession("/project", initial);
  expect(owner).toMatchObject({ sessionId: "1", runtimePid: 123 });
  expect(idlePreviewSession("/project", { ...initial, runtime_pid: 0 })).toBeUndefined();
  expect(isSameIdlePreview(owner, idlePreviewSession("/project", { ...initial, session_id: "2" }))).toBe(false);
  expect(isSameIdlePreview(owner, idlePreviewSession("/project", { ...initial, runtime_pid: 124 }))).toBe(false);
});
