// Exercise the production Bridge scheduler with an isolated Maker home and a fake npm registry.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isUp, startProcess, stopProcessTree, waitUntilUp } from "./smoke-utils.mjs";

const base = "http://127.0.0.1:43130";
const home = fs.mkdtempSync(path.join(os.tmpdir(), "tmw-maker-updates-"));
const children = [];
const old = "0.0.49";
const registryCalls = path.join(home, "registry-checked");
const deferred = path.join(home, "update-deferred");
const fakeRegistry = `
  import fs from "node:fs";
  const set = globalThis.setTimeout;
  globalThis.setTimeout = (fn, delay, ...args) => {
    if (delay === 300000) fs.writeFileSync(${JSON.stringify(deferred)}, "yes");
    return set(fn, delay === 45000 ? 50 : delay === 300000 ? 350 : delay, ...args);
  };
  globalThis.fetch = async (url) => {
    if (!String(url).includes("registry.npmjs.org")) throw new Error("unexpected external request");
    fs.writeFileSync(${JSON.stringify(registryCalls)}, "yes");
    return Response.json({ "dist-tags": { latest: ${JSON.stringify(old)} }, versions: { ${JSON.stringify(old)}: {} } });
  };
`;
const waitFile = async (filename) => {
  const end = Date.now() + 8_000;
  while (!fs.existsSync(filename) && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.ok(fs.existsSync(filename), `did not observe ${path.basename(filename)}`);
};
try {
  if (await isUp(`${base}/api/health`)) throw new Error("43130 already in use");
  const makerHome = path.join(home, ".taptap-maker");
  const runtimeRoot = path.join(makerHome, "mcp-runtime");
  const dist = path.join(runtimeRoot, old, "dist");
  fs.mkdirSync(dist, { recursive: true });
  fs.writeFileSync(path.join(dist, "maker.js"), "throw new Error('no real Maker CLI expected');\n");
  const project = fs.realpathSync(home);
  const preview = path.join(makerHome, "preview", createHash("sha256").update(project).digest("hex"));
  fs.mkdirSync(preview, { recursive: true });
  const session = path.join(preview, "session.json");
  fs.writeFileSync(session, JSON.stringify({ project_realpath: project, state: "running", runtime_pid: process.pid, session_id: "test-session" }));
  startProcess(children, process.execPath, ["--import", "tsx", "--import", `data:text/javascript,${encodeURIComponent(fakeRegistry)}`, "packages/bridge/src/index.ts"], {
    env: { HOME: home, USERPROFILE: home, TAPMAKERWORK_BRIDGE_PORT: "43130", TAPMAKERWORK_PROJECT: "" }
  });
  await waitUntilUp(`${base}/api/health`, 15_000);
  const getMakerVersion = async () => (await (await fetch(`${base}/api/health`)).json()).makerVersion;
  assert.equal(await getMakerVersion(), old);
  await waitFile(deferred);
  assert.equal(fs.existsSync(registryCalls), false, "不能在已运行预览时检查并安装");
  fs.unlinkSync(session);
  await waitFile(registryCalls);
  assert.equal(await getMakerVersion(), old);
  assert.deepEqual(fs.readdirSync(runtimeRoot), [old]);
  console.log("PASS: 正在运行的预览推迟自动检查；会话停止后重试；官方通道无新版时保留旧版。使用假注册表和隔离 Home。");
} finally {
  for (const child of children) {
    const exited = child.exitCode === null && child.signalCode === null ? once(child, "exit") : undefined;
    stopProcessTree(child);
    await exited;
  }
  fs.rmSync(home, { recursive: true, force: true });
}
