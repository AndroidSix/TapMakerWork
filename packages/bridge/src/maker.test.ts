import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import * as childProcess from "node:child_process";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  checkNodeRuntimeUpdates,
  checkMakerRuntimeUpdates,
  compareMakerVersions,
  discoverNodeRuntime,
  listInstalledNodeRuntimes,
  listInstalledMakerRuntimes,
  readMakerRuntimePreference,
  installMakerRuntimeVersion,
  makerAutoUpdateTarget,
  makerCliMutationInProgress,
  runMakerBuild,
  resolveNpxExecutable,
  resolveSystemNodeRuntime,
  selectMakerRuntime,
  writeMakerRuntimePreference
} from "./maker.js";

vi.mock("node:child_process", { spy: true });

const temporaryDirectories: string[] = [];

function temporaryDirectory(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "tapmakerwork-maker-"));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const directory of temporaryDirectories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

describe("Maker runtime selection", () => {
  it("finds npx beside node when the process PATH does not include it", () => {
    const bin = path.join(temporaryDirectory(), "bin");
    fs.mkdirSync(bin);
    const node = path.join(bin, process.platform === "win32" ? "node.exe" : "node");
    const npx = path.join(bin, process.platform === "win32" ? "npx.cmd" : "npx");
    fs.writeFileSync(node, "");
    fs.writeFileSync(npx, "");
    expect(resolveNpxExecutable(node)).toBe(npx);
  });

  it("sorts stable and prerelease versions using semver precedence", () => {
    expect(compareMakerVersions("0.0.34-beta.7", "0.0.34-beta.4")).toBeGreaterThan(0);
    expect(compareMakerVersions("0.0.34", "0.0.34-beta.7")).toBeGreaterThan(0);
    expect(compareMakerVersions("0.0.35-beta.1", "0.0.34")).toBeGreaterThan(0);
    expect(compareMakerVersions("1.0.1", "0.0.49")).toBeGreaterThan(0);
  });

  it("uses the newest installed device version and supports stable/beta channels", () => {
    const root = temporaryDirectory();
    for (const version of ["0.0.32", "0.0.34-beta.4", "0.0.34-beta.7"]) {
      const dist = path.join(root, version, "dist");
      fs.mkdirSync(dist, { recursive: true });
      fs.writeFileSync(path.join(dist, "maker.js"), "", "utf8");
    }
    const installed = listInstalledMakerRuntimes(root);
    expect(installed.map((runtime) => runtime.version)).toEqual(["0.0.34-beta.7", "0.0.34-beta.4", "0.0.32"]);
    expect(selectMakerRuntime(installed, { mode: "device" })?.version).toBe("0.0.34-beta.7");
    expect(selectMakerRuntime(installed, { mode: "stable" })?.version).toBe("0.0.32");
    expect(selectMakerRuntime(installed, { mode: "beta" })?.version).toBe("0.0.34-beta.7");
  });

  it("merges Maker versions installed under different account homes, preferring the first root", () => {
    const activeRoot = temporaryDirectory();
    const otherAccountRoot = temporaryDirectory();
    const install = (root: string, version: string) => {
      fs.mkdirSync(path.join(root, version, "dist"), { recursive: true });
      fs.writeFileSync(path.join(root, version, "dist", "maker.js"), "", "utf8");
    };
    install(activeRoot, "0.0.32");
    install(otherAccountRoot, "0.0.32");
    install(otherAccountRoot, "0.0.40");
    const installed = listInstalledMakerRuntimes([activeRoot, otherAccountRoot, path.join(activeRoot, "missing")]);
    expect(installed.map((runtime) => runtime.version)).toEqual(["0.0.40", "0.0.32"]);
    expect(installed.find((runtime) => runtime.version === "0.0.32")?.entry).toBe(path.join(activeRoot, "0.0.32", "dist", "maker.js"));
  });

  it("persists an explicit version preference atomically", () => {
    const preferenceFile = path.join(temporaryDirectory(), "settings", "maker-runtime.json");
    expect(readMakerRuntimePreference(preferenceFile)).toEqual({ mode: "device" });
    writeMakerRuntimePreference({ mode: "version", version: "0.0.34-beta.7" }, preferenceFile);
    expect(readMakerRuntimePreference(preferenceFile)).toEqual({ mode: "version", version: "0.0.34-beta.7" });
  });

  it("reads stable and beta dist-tags from the official registry catalog", async () => {
    const fakeFetch = async () => new Response(JSON.stringify({
      versions: { "0.0.32": {}, "0.0.34-beta.4": {}, "0.0.34-beta.7": {} },
      "dist-tags": { latest: "0.0.32", beta: "0.0.34-beta.7" }
    }), { status: 200 });
    const catalog = await checkMakerRuntimeUpdates(fakeFetch as typeof fetch);
    expect(catalog.stable).toBe("0.0.32");
    expect(catalog.beta).toBe("0.0.34-beta.7");
  });

  it("keeps stable and beta channels separate when registry tags are malformed", async () => {
    const fakeFetch = async () => new Response(JSON.stringify({
      versions: { "0.0.34": {}, "0.0.35-beta.2": {} },
      "dist-tags": { latest: "0.0.35-beta.2", beta: "0.0.34" }
    }), { status: 200 });
    const catalog = await checkMakerRuntimeUpdates(fakeFetch as typeof fetch);
    expect(catalog.stable).toBe("0.0.34");
    expect(catalog.beta).toBe("0.0.35-beta.2");
  });

  it("selects only the newest stable LTS Node.js release", async () => {
    const fakeFetch = async () => new Response(JSON.stringify([
      { version: "v26.1.0", lts: false },
      { version: "v24.8.1", lts: "Krypton" },
      { version: "v22.20.0", lts: "Jod" }
    ]), { status: 200 });
    const catalog = await checkNodeRuntimeUpdates(fakeFetch as typeof fetch);
    expect(catalog.stable).toBe("24.8.1");
  });

  it("keeps legacy managed Node.js runtimes listed without overriding the system runtime", () => {
    const root = temporaryDirectory();
    const executableName = process.platform === "win32" ? "node.exe" : "node";
    for (const version of ["22.20.0", "24.8.1"]) {
      const bin = path.join(root, version, "node_modules", "node", "bin");
      fs.mkdirSync(bin, { recursive: true });
      fs.writeFileSync(path.join(bin, executableName), "", "utf8");
    }
    expect(listInstalledNodeRuntimes(root).map((runtime) => runtime.version)).toEqual(["24.8.1", "22.20.0"]);
    expect(discoverNodeRuntime()).toMatchObject({ source: expect.stringMatching(/device|embedded/) });
  });

  it("resolves the real system executable and ignores invalid candidates", () => {
    expect(resolveSystemNodeRuntime([path.join(temporaryDirectory(), "missing-node"), process.execPath])).toMatchObject({
      executable: fs.realpathSync(process.execPath),
      version: process.version.replace(/^v/, ""),
      source: "device"
    });
  });

  it("detects Windows supervisor-unreachable Maker failures", async () => {
    const { isPreviewSupervisorUnreachable, parseMakerCliFailure, formatMakerPreviewError } = await import("./maker.js");
    const raw = '{"ok":false,"protocol_version":1,"result":"FAIL","error":"Error: Preview supervisor is unreachable. Process ownership is unverified; no PID was killed and no session was restarted.","artifacts":[]}';
    expect(isPreviewSupervisorUnreachable(raw)).toBe(true);
    expect(isPreviewSupervisorUnreachable("Previous preview ownership could not be verified. Refusing to start a duplicate session.")).toBe(true);
    expect(parseMakerCliFailure(raw)?.ok).toBe(false);
    expect(formatMakerPreviewError(raw)).toContain("Supervisor 不可达");
    expect(formatMakerPreviewError(raw)).toContain("session.json");
  });

  it("detects missing Maker local preview runtime", async () => {
    const { isPreviewRuntimeMissing, formatMakerPreviewError } = await import("./maker.js");
    const payload = {
      ok: false,
      install_state: "missing",
      error: "Runtime is missing. With host approval, run taptap-maker preview install --target-dir <PROJECT_ABSOLUTE_PATH>, then retry start."
    };
    expect(isPreviewRuntimeMissing(payload)).toBe(true);
    expect(isPreviewRuntimeMissing(payload.error)).toBe(true);
    expect(formatMakerPreviewError(payload)).toContain("本地预览 Runtime 尚未安装");
  });

  it("detects Maker console version conflicts", async () => {
    const { isConsoleVersionConflict, formatMakerPreviewError } = await import("./maker.js");
    const message = "Another Maker version is serving the console. Stop that console before opening this version.";
    expect(isConsoleVersionConflict(message)).toBe(true);
    expect(isConsoleVersionConflict({ error: message })).toBe(true);
    expect(formatMakerPreviewError(message)).toContain("自动执行 console stop");
  });

  it("retires dead Maker preview session records without killing processes", async () => {
    const {
      resolveMakerPreviewDirectory,
      retireStaleMakerPreviewSession,
      probeProcessPresence
    } = await import("./maker.js");
    const project = temporaryDirectory();
    const makerHome = temporaryDirectory();
    const previewDir = resolveMakerPreviewDirectory(project, makerHome);
    fs.mkdirSync(previewDir, { recursive: true });
    const sessionPath = path.join(previewDir, "session.json");
    fs.writeFileSync(sessionPath, JSON.stringify({
      protocol_version: 1,
      project_realpath: fs.realpathSync(project),
      state: "running",
      supervisor_pid: 0,
      runtime_pid: 0,
      session_id: "00000000-0000-4000-8000-000000000001"
    }), "utf8");
    fs.writeFileSync(path.join(previewDir, "operation.lock"), JSON.stringify({ pid: 0 }), "utf8");

    expect(probeProcessPresence(0)).toBe("missing");
    const retired = retireStaleMakerPreviewSession(project, { makerHome });
    expect(retired.retired).toBe(true);
    expect(fs.existsSync(sessionPath)).toBe(false);
    expect(fs.existsSync(path.join(previewDir, "operation.lock"))).toBe(false);
    expect(fs.readdirSync(previewDir).some((name) => name.startsWith("session.json.retired."))).toBe(true);
  });

  it("refuses to retire a session when a recorded PID is still alive", async () => {
    const { resolveMakerPreviewDirectory, retireStaleMakerPreviewSession } = await import("./maker.js");
    const project = temporaryDirectory();
    const makerHome = temporaryDirectory();
    const previewDir = resolveMakerPreviewDirectory(project, makerHome);
    fs.mkdirSync(previewDir, { recursive: true });
    fs.writeFileSync(path.join(previewDir, "session.json"), JSON.stringify({
      protocol_version: 1,
      project_realpath: fs.realpathSync(project),
      state: "running",
      supervisor_pid: process.pid,
      runtime_pid: 0
    }), "utf8");
    const retired = retireStaleMakerPreviewSession(project, { makerHome });
    expect(retired.retired).toBe(false);
    expect(retired.reason).toContain("pids_not_safe");
    expect(fs.existsSync(path.join(previewDir, "session.json"))).toBe(true);
  });
});

describe("automatic Maker updates", () => {
  it("follows the published stable tag across major versions without changing channels", async () => {
    const catalog = await checkMakerRuntimeUpdates(async (url) => {
      expect(url).toBe("https://registry.npmjs.org/@taptap%2fmaker");
      return Response.json({
        versions: { "0.0.49": {}, "1.0.3": {}, "1.0.4": {}, "1.1.0-beta.1": {} },
        "dist-tags": { latest: "1.0.3", beta: "1.1.0-beta.1" }
      });
    });
    expect(makerAutoUpdateTarget({ mode: "stable" }, "0.0.49", catalog.publishedStable)).toBe("1.0.3");
    expect(makerAutoUpdateTarget({ mode: "device" }, "0.0.49", catalog.publishedStable)).toBe("1.0.3");
    expect(makerAutoUpdateTarget({ mode: "device" }, "1.0.3", catalog.publishedStable)).toBeUndefined();
    expect(makerAutoUpdateTarget({ mode: "stable" }, "1.0.4", catalog.publishedStable)).toBeUndefined();
    expect(makerAutoUpdateTarget({ mode: "stable", autoUpdate: false }, "0.0.49", catalog.publishedStable)).toBeUndefined();
    expect(makerAutoUpdateTarget({ mode: "version", version: "0.0.49" }, "0.0.49", catalog.publishedStable)).toBeUndefined();
    expect(makerAutoUpdateTarget({ mode: "beta" }, "0.0.49", catalog.publishedStable)).toBeUndefined();
    expect(makerAutoUpdateTarget({ mode: "device" }, "1.0.0-beta.2", catalog.publishedStable)).toBeUndefined();
    expect(makerAutoUpdateTarget({ mode: "stable" }, undefined, catalog.publishedStable)).toBeUndefined();
  });

  it("does not guess a stable release when latest is missing, beta, absent from the catalog or unavailable", async () => {
    for (const latest of [undefined, "1.0.1", "2.0.0-beta.1"]) {
      const catalog = await checkMakerRuntimeUpdates(async () => Response.json({ versions: { "0.0.49": {} }, "dist-tags": { latest } }));
      expect(catalog.publishedStable).toBeUndefined();
    }
    await expect(checkMakerRuntimeUpdates(async () => new Response(null, { status: 404 }))).rejects.toThrow("maker_registry_404");
  });

  it("persists opting out across preference changes", () => {
    const file = path.join(temporaryDirectory(), "maker-runtime.json");
    writeMakerRuntimePreference({ mode: "stable", autoUpdate: false }, file);
    writeMakerRuntimePreference({ ...readMakerRuntimePreference(file), mode: "device" }, file);
    expect(readMakerRuntimePreference(file)).toEqual({ mode: "device", autoUpdate: false });
  });

  it.each([true, false])("publishes only a successfully verified staged runtime (success=%s)", async (ok) => {
    const home = temporaryDirectory();
    const root = path.join(home, ".taptap-maker", "mcp-runtime");
    const oldDist = path.join(root, "0.0.49", "dist");
    fs.mkdirSync(oldDist, { recursive: true });
    fs.writeFileSync(path.join(oldDist, "maker.js"), "previous runtime");
    vi.spyOn(os, "homedir").mockReturnValue(home);
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
    const spawn = vi.mocked(childProcess.spawn).mockReturnValue(child as unknown as ReturnType<typeof childProcess.spawn>);
    const pending = installMakerRuntimeVersion("1.0.3", 3_000, { runtimeOnly: true });
    const [,, launch] = spawn.mock.calls[0]!;
    expect(spawn.mock.calls[0]?.[1]).toEqual(expect.arrayContaining([
      "--registry=https://registry.npmjs.org", "@taptap/maker@1.0.3", "mcp", "verify"
    ]));
    const staged = path.join((launch as childProcess.SpawnOptions).env?.TAPTAP_MAKER_HOME ?? "", "mcp-runtime", "1.0.3", "dist");
    fs.mkdirSync(staged, { recursive: true });
    fs.writeFileSync(path.join(staged, "maker.js"), "new runtime");
    expect(listInstalledMakerRuntimes(root).map((item) => item.version)).toEqual(["0.0.49"]);
    await expect(runMakerBuild({ node: "unused", entry: "unused", version: "0.0.49" }, home)).rejects.toThrow("正在自动更新");
    child.stdout.write(JSON.stringify({ ok, error: ok ? undefined : "npm version not found" }));
    child.emit("close", 0);
    if (ok) await expect(pending).resolves.toMatchObject({ ok: true });
    else await expect(pending).rejects.toThrow("npm version not found");
    expect(fs.readdirSync(root).sort()).toEqual(ok ? ["0.0.49", "1.0.3"] : ["0.0.49"]);
    expect(fs.readFileSync(path.join(oldDist, "maker.js"), "utf8")).toBe("previous runtime");
  });

  it("does not start installation while a Maker build subprocess is running", async () => {
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
    const spawn = vi.mocked(childProcess.spawn).mockReturnValue(child as unknown as ReturnType<typeof childProcess.spawn>);
    const build = runMakerBuild({ node: "unused", entry: "unused", version: "0.0.49" }, temporaryDirectory());
    expect(makerCliMutationInProgress()).toBe(true);
    await expect(installMakerRuntimeVersion("1.0.3", 3_000, { runtimeOnly: true })).rejects.toThrow("maker_cli_busy");
    expect(spawn).toHaveBeenCalledTimes(1);
    child.stdout.write('{"ok":true}');
    child.emit("close", 0);
    await build;
    expect(makerCliMutationInProgress()).toBe(false);
  });
});

describe("npm tool launch", () => {
  const upgradeArgs = ["-y", "--package", "@taptap/maker@1.2.3", "taptap-maker", "upgrade", "--json"];

  it("runs npm's bundled npx-cli.js with node instead of the Windows .cmd shim", async () => {
    const { resolveNpmToolLaunch } = await import("./maker.js");
    const node = path.join("C:", "nodejs", "node.exe");
    const cli = path.join("C:", "nodejs", "node_modules", "npm", "bin", "npx-cli.js");
    const launch = resolveNpmToolLaunch("npx", node, upgradeArgs, "win32", (candidate) => candidate === cli, () => undefined);
    expect(launch).toEqual({ command: node, args: [cli, ...upgradeArgs], windowsVerbatimArguments: false });
  });

  it("finds npm's CLI entry in the Unix lib layout", async () => {
    const { resolveNpmToolLaunch } = await import("./maker.js");
    const cli = path.join("/opt/node/bin", "..", "lib", "node_modules", "npm", "bin", "npm-cli.js");
    const launch = resolveNpmToolLaunch("npm", "/opt/node/bin/node", ["install"], "darwin", (candidate) => candidate === cli, () => undefined);
    expect(launch?.command).toBe("/opt/node/bin/node");
    expect(launch?.args).toEqual([cli, "install"]);
  });

  it("wraps a Windows .cmd shim in a quoted cmd.exe call when no CLI entry exists", async () => {
    const { resolveNpmToolLaunch } = await import("./maker.js");
    const shim = "C:\\Program Files\\nodejs\\npx.cmd";
    const launch = resolveNpmToolLaunch("npx", "C:\\Users\\A B\\node.exe", [...upgradeArgs, "C:\\Users\\A B\\cache"], "win32", () => false, () => shim);
    expect(launch?.command).toBe("cmd.exe");
    expect(launch?.windowsVerbatimArguments).toBe(true);
    expect(launch?.args.slice(0, 3)).toEqual(["/d", "/s", "/c"]);
    expect(launch?.args[3]).toBe(`""${shim}" -y --package @taptap/maker@1.2.3 taptap-maker upgrade --json "C:\\Users\\A B\\cache""`);
  });

  it("reports nothing when neither npm nor npx can be found", async () => {
    const { resolveNpmToolLaunch } = await import("./maker.js");
    expect(resolveNpmToolLaunch("npx", "/usr/bin/node", [], "linux", () => false, () => undefined)).toBeUndefined();
  });
});
