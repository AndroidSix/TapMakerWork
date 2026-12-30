import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { listAccountHomes } from "./maker-accounts.js";
import { createPrivateBrowserOverride } from "./private-browser.js";

const MAKER_PACKAGE = "@taptap/maker";
const NPM_REGISTRY = "https://registry.npmjs.org";
const VERSION_PATTERN = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

export type MakerRuntimeMode = "device" | "stable" | "beta" | "version";

export interface MakerRuntimePreference {
  mode: MakerRuntimeMode;
  version?: string | undefined;
  autoUpdate?: boolean;
}

export interface MakerRemoteVersions {
  stable?: string | undefined;
  publishedStable?: string | undefined;
  beta?: string | undefined;
  versions: string[];
  checkedAt: string;
}

export interface MakerRuntime {
  node: string;
  entry: string;
  version: string;
}

export interface NodeRuntime {
  executable: string;
  version: string;
  source: "device" | "managed" | "embedded";
}

export interface NodeRemoteVersion {
  stable?: string | undefined;
  checkedAt: string;
}

function makerRuntimeRoot(): string {
  return path.join(os.homedir(), ".taptap-maker", "mcp-runtime");
}

function makerPreferenceFile(): string {
  return path.join(os.homedir(), ".tapmakerwork", "maker-runtime.json");
}

function nodeRuntimeRoot(): string {
  return path.join(os.homedir(), ".tapmakerwork", "node-runtime");
}

function normalizedNodeVersion(version: string): string {
  return version.trim().replace(/^v/i, "");
}

function parsedVersion(version: string): { core: number[]; prerelease: string[] } | undefined {
  const match = VERSION_PATTERN.exec(version);
  if (!match) return undefined;
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    prerelease: match[4]?.split(".") ?? []
  };
}

export function compareMakerVersions(leftVersion: string, rightVersion: string): number {
  const left = parsedVersion(leftVersion);
  const right = parsedVersion(rightVersion);
  if (!left || !right) return leftVersion.localeCompare(rightVersion, undefined, { numeric: true });
  for (let index = 0; index < 3; index += 1) {
    const difference = (left.core[index] ?? 0) - (right.core[index] ?? 0);
    if (difference) return difference;
  }
  if (!left.prerelease.length && right.prerelease.length) return 1;
  if (left.prerelease.length && !right.prerelease.length) return -1;
  for (let index = 0; index < Math.max(left.prerelease.length, right.prerelease.length); index += 1) {
    const leftPart = left.prerelease[index];
    const rightPart = right.prerelease[index];
    if (leftPart == null) return -1;
    if (rightPart == null) return 1;
    const leftNumber = /^\d+$/.test(leftPart) ? Number(leftPart) : undefined;
    const rightNumber = /^\d+$/.test(rightPart) ? Number(rightPart) : undefined;
    if (leftNumber !== undefined && rightNumber !== undefined && leftNumber !== rightNumber) return leftNumber - rightNumber;
    if (leftNumber !== undefined && rightNumber === undefined) return -1;
    if (leftNumber === undefined && rightNumber !== undefined) return 1;
    const difference = leftPart.localeCompare(rightPart);
    if (difference) return difference;
  }
  return 0;
}

export function listInstalledNodeRuntimes(runtimeRoot = nodeRuntimeRoot()): NodeRuntime[] {
  if (!fs.existsSync(runtimeRoot)) return [];
  const executableName = process.platform === "win32" ? "node.exe" : "node";
  return fs.readdirSync(runtimeRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && VERSION_PATTERN.test(normalizedNodeVersion(entry.name)))
    .map((entry) => {
      const version = normalizedNodeVersion(entry.name);
      return {
        version,
        executable: path.join(runtimeRoot, entry.name, "node_modules", "node", "bin", executableName),
        source: "managed" as const
      };
    })
    .filter((runtime) => fs.existsSync(runtime.executable))
    .sort((left, right) => compareMakerVersions(right.version, left.version));
}

function commandOutput(command: string, args: string[]): string {
  try {
    return execFileSync(command, args, {
      encoding: "utf8",
      timeout: 4_000,
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"]
    }).trim();
  } catch {
    return "";
  }
}

function systemNodeCandidates(): string[] {
  const candidates = [process.env.TAPMAKERWORK_NODE, process.env.NODE];
  const executableName = process.platform === "win32" ? "node.exe" : "node";
  for (const directory of (process.env.PATH || "").split(path.delimiter).filter(Boolean)) {
    candidates.push(path.join(directory, executableName));
  }
  if (process.platform === "win32") {
    candidates.push(...commandOutput("where.exe", ["node"]).split(/\r?\n/));
    if (process.env.ProgramFiles) candidates.push(path.join(process.env.ProgramFiles, "nodejs", "node.exe"));
    if (process.env.LOCALAPPDATA) {
      candidates.push(path.join(process.env.LOCALAPPDATA, "Programs", "nodejs", "node.exe"));
      candidates.push(path.join(process.env.LOCALAPPDATA, "Volta", "bin", "node.exe"));
    }
  } else {
    const shell = process.env.SHELL && fs.existsSync(process.env.SHELL) ? process.env.SHELL : "/bin/zsh";
    candidates.push(...commandOutput(shell, ["-lic", "command -v node"]).split(/\r?\n/));
    candidates.push("/opt/homebrew/bin/node", "/usr/local/bin/node", "/usr/bin/node");
  }
  return [...new Set(candidates.map((candidate) => candidate?.trim()).filter((candidate): candidate is string => Boolean(candidate)))];
}

export function resolveSystemNodeRuntime(candidates = systemNodeCandidates()): NodeRuntime | undefined {
  for (const candidate of candidates) {
    try {
      if (!path.isAbsolute(candidate) || !fs.existsSync(candidate) || !fs.statSync(candidate).isFile()) continue;
      const version = normalizedNodeVersion(commandOutput(candidate, ["--version"]));
      if (!VERSION_PATTERN.test(version)) continue;
      return { executable: fs.realpathSync(candidate), version, source: "device" };
    } catch {
      // Keep probing: GUI apps often inherit an incomplete PATH on a new machine.
    }
  }
  return undefined;
}

export function discoverNodeRuntime(): NodeRuntime {
  return resolveSystemNodeRuntime() ?? {
    executable: process.execPath,
    version: normalizedNodeVersion(process.version),
    source: "embedded"
  };
}

/**
 * `~/.taptap-maker` is a link to the active account home, so each account keeps its own
 * `mcp-runtime`. Scan every account so switching accounts does not hide installed versions.
 */
function makerRuntimeRoots(): string[] {
  try {
    return [makerRuntimeRoot(), ...listAccountHomes().map((home) => path.join(home, "mcp-runtime"))];
  } catch {
    return [makerRuntimeRoot()];
  }
}

export function listInstalledMakerRuntimes(runtimeRoots: string | string[] = makerRuntimeRoots()): MakerRuntime[] {
  const node = discoverNodeRuntime().executable;
  const byVersion = new Map<string, MakerRuntime>();
  for (const runtimeRoot of typeof runtimeRoots === "string" ? [runtimeRoots] : runtimeRoots) {
    if (!fs.existsSync(runtimeRoot)) continue;
    for (const entry of fs.readdirSync(runtimeRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || byVersion.has(entry.name) || !VERSION_PATTERN.test(entry.name)) continue;
      const makerEntry = path.join(runtimeRoot, entry.name, "dist", "maker.js");
      if (fs.existsSync(makerEntry)) byVersion.set(entry.name, { node, version: entry.name, entry: makerEntry });
    }
  }
  return [...byVersion.values()].sort((a, b) => compareMakerVersions(b.version, a.version));
}

export async function checkNodeRuntimeUpdates(fetchImpl: typeof fetch = fetch): Promise<NodeRemoteVersion> {
  const response = await fetchImpl("https://nodejs.org/dist/index.json", {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(10_000)
  });
  if (!response.ok) throw new Error(`node_registry_${response.status}`);
  const data = await response.json() as Array<{ version?: string; lts?: string | boolean }>;
  const stable = data
    .map((release) => ({ version: normalizedNodeVersion(release.version || ""), lts: release.lts }))
    .filter((release) => release.lts && VERSION_PATTERN.test(release.version) && !release.version.includes("-"))
    .sort((left, right) => compareMakerVersions(right.version, left.version))[0]?.version;
  return { stable, checkedAt: new Date().toISOString() };
}

export interface NpmToolLaunch {
  command: string;
  args: string[];
  windowsVerbatimArguments: boolean;
}

function quoteForCmd(value: string): string {
  return /^[\w@.\-/:=\\]+$/.test(value) ? value : `"${value.replace(/"/g, '""')}"`;
}

/**
 * Node >= 18.20.2 refuses to spawn `.cmd` shims without a shell (EINVAL), so on Windows
 * prefer running npm's own JS entry with node, and fall back to an explicitly quoted cmd.exe call.
 */
export function resolveNpmToolLaunch(
  tool: "npm" | "npx",
  nodeExecutable: string,
  toolArgs: string[],
  platform: NodeJS.Platform = process.platform,
  exists: (candidate: string) => boolean = fs.existsSync,
  findShim: () => string | undefined = () => tool === "npx" ? resolveNpxExecutable(nodeExecutable) : undefined
): NpmToolLaunch | undefined {
  const nodeDirectory = path.dirname(nodeExecutable);
  const cliEntries = [
    path.join(nodeDirectory, "node_modules", "npm", "bin", `${tool}-cli.js`),
    path.join(nodeDirectory, "..", "lib", "node_modules", "npm", "bin", `${tool}-cli.js`)
  ];
  const cliEntry = cliEntries.find((candidate) => exists(candidate));
  if (cliEntry) return { command: nodeExecutable, args: [cliEntry, ...toolArgs], windowsVerbatimArguments: false };

  const shimName = platform === "win32" ? `${tool}.cmd` : tool;
  const adjacentShim = path.join(nodeDirectory, shimName);
  const shim = exists(adjacentShim) ? adjacentShim : findShim();
  if (!shim) return undefined;
  if (platform !== "win32") return { command: shim, args: toolArgs, windowsVerbatimArguments: false };
  const commandLine = [shim, ...toolArgs].map(quoteForCmd).join(" ");
  return { command: "cmd.exe", args: ["/d", "/s", "/c", `"${commandLine}"`], windowsVerbatimArguments: true };
}

export function installNodeRuntimeVersion(
  requestedVersion: string,
  runtimeRoot = nodeRuntimeRoot(),
  timeoutMs = 10 * 60_000
): Promise<NodeRuntime> {
  const version = normalizedNodeVersion(requestedVersion);
  if (!VERSION_PATTERN.test(version) || version.includes("-")) return Promise.reject(new Error("invalid_node_version"));
  const target = path.join(runtimeRoot, version);
  fs.mkdirSync(target, { recursive: true });
  const installArgs = [
    "install",
    "--prefix",
    target,
    `node@${version}`,
    "--no-save",
    "--omit=dev",
    "--no-audit",
    "--no-fund"
  ];
  const npmEntry = process.env.npm_execpath;
  const launch = npmEntry && fs.existsSync(npmEntry)
    ? { command: process.execPath, args: [npmEntry, ...installArgs], windowsVerbatimArguments: false }
    : resolveNpmToolLaunch("npm", discoverNodeRuntime().executable, installArgs);
  if (!launch) return Promise.reject(new Error("未找到 npm。请先安装带 npm 的 Node.js，再重试。"));
  return new Promise((resolve, reject) => {
    const child = spawn(launch.command, launch.args, {
      cwd: target,
      shell: false,
      windowsHide: true,
      windowsVerbatimArguments: launch.windowsVerbatimArguments,
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill("SIGTERM"), timeoutMs);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (value: string) => { stdout += value; });
    child.stderr.on("data", (value: string) => { stderr += value; });
    child.once("error", reject);
    child.once("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) return reject(new Error(stderr.trim() || stdout.trim() || `node_install_exit_${code}`));
      const installed = listInstalledNodeRuntimes(runtimeRoot).find((runtime) => runtime.version === version);
      if (!installed) return reject(new Error("node_install_not_found_after_install"));
      resolve(installed);
    });
  });
}

export function readMakerRuntimePreference(preferenceFile = makerPreferenceFile()): MakerRuntimePreference {
  try {
    const value = JSON.parse(fs.readFileSync(preferenceFile, "utf8")) as Partial<MakerRuntimePreference>;
    const settings = typeof value.autoUpdate === "boolean" ? { autoUpdate: value.autoUpdate } : {};
    if (value.mode === "device" || value.mode === "stable" || value.mode === "beta") return { mode: value.mode, ...settings };
    if (value.mode === "version" && typeof value.version === "string" && VERSION_PATTERN.test(value.version)) return { mode: "version", version: value.version, ...settings };
  } catch {
    // Missing or invalid preferences intentionally fall back to the device default.
  }
  return { mode: "device" };
}

export function writeMakerRuntimePreference(preference: MakerRuntimePreference, preferenceFile = makerPreferenceFile()): void {
  const settings = typeof preference.autoUpdate === "boolean" ? { autoUpdate: preference.autoUpdate } : {};
  const normalized = preference.mode === "version"
    ? { mode: "version" as const, version: preference.version, ...settings }
    : { mode: preference.mode, ...settings };
  if (normalized.mode === "version" && (!normalized.version || !VERSION_PATTERN.test(normalized.version))) throw new Error("invalid_maker_version");
  fs.mkdirSync(path.dirname(preferenceFile), { recursive: true });
  const temporary = `${preferenceFile}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temporary, `${JSON.stringify(normalized, null, 2)}\n`, "utf8");
    fs.renameSync(temporary, preferenceFile);
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
}

export function selectMakerRuntime(installed: MakerRuntime[], preference: MakerRuntimePreference): MakerRuntime | undefined {
  if (preference.mode === "version") return installed.find((runtime) => runtime.version === preference.version);
  if (preference.mode === "stable") return installed.find((runtime) => !parsedVersion(runtime.version)?.prerelease.length);
  if (preference.mode === "beta") return installed.find((runtime) => Boolean(parsedVersion(runtime.version)?.prerelease.length));
  return installed[0];
}

export function discoverMakerRuntime(): MakerRuntime | undefined {
  return selectMakerRuntime(listInstalledMakerRuntimes(), readMakerRuntimePreference());
}

function isStableMakerVersion(version: string | undefined): version is string {
  return typeof version === "string" && VERSION_PATTERN.test(version) && !version.includes("-");
}

export function followsMakerStable(preference: MakerRuntimePreference, version: string | undefined): boolean {
  return (preference.mode === "stable" || preference.mode === "device") && isStableMakerVersion(version);
}

export function makerAutoUpdateTarget(
  preference: MakerRuntimePreference,
  current: string | undefined,
  publishedStable: string | undefined
): string | undefined {
  if (preference.autoUpdate === false || !followsMakerStable(preference, current) || !current || !isStableMakerVersion(publishedStable)) return;
  if (compareMakerVersions(publishedStable, current) > 0) return publishedStable;
}

export async function checkMakerRuntimeUpdates(fetchImpl: typeof fetch = fetch): Promise<MakerRemoteVersions> {
  const response = await fetchImpl(`${NPM_REGISTRY}/@taptap%2fmaker`, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(10_000)
  });
  if (!response.ok) throw new Error(`maker_registry_${response.status}`);
  const data = await response.json() as { versions?: Record<string, unknown>; "dist-tags"?: { latest?: string; beta?: string } };
  const versions = Object.keys(data.versions ?? {}).filter((version) => VERSION_PATTERN.test(version)).sort(compareMakerVersions).reverse();
  const stableTag = data["dist-tags"]?.latest;
  const betaTag = data["dist-tags"]?.beta;
  const stable = isStableMakerVersion(stableTag) ? stableTag : undefined;
  const beta = betaTag && VERSION_PATTERN.test(betaTag) && parsedVersion(betaTag)?.prerelease.length ? betaTag : undefined;
  return {
    stable: stable ?? versions.find((version) => !parsedVersion(version)?.prerelease.length),
    publishedStable: stable && versions.includes(stable) ? stable : undefined,
    beta: beta ?? versions.find((version) => Boolean(parsedVersion(version)?.prerelease.length)),
    versions: versions.slice(0, 20),
    checkedAt: new Date().toISOString()
  };
}

export function resolveNpxExecutable(nodeExecutable: string): string | undefined {
  const name = process.platform === "win32" ? "npx.cmd" : "npx";
  const candidates = [path.join(path.dirname(nodeExecutable), name)];
  if (process.platform === "win32") {
    candidates.push(...commandOutput("where.exe", ["npx"]).split(/\r?\n/));
  } else {
    const shell = process.env.SHELL && fs.existsSync(process.env.SHELL) ? process.env.SHELL : "/bin/zsh";
    candidates.push(path.join(os.homedir(), ".npm-global", "bin", name), "/opt/homebrew/bin/npx", "/usr/local/bin/npx");
    candidates.push(...commandOutput(shell, ["-lic", "command -v npx"]).split(/\r?\n/));
  }
  for (const candidate of candidates) {
    const executable = candidate.trim();
    if (!executable || !path.isAbsolute(executable) || !fs.existsSync(executable)) continue;
    return executable;
  }
  return undefined;
}

let makerCliMutations = 0;
let makerRuntimeOnlyInstallRunning = false;

export function makerCliMutationInProgress(): boolean {
  return makerCliMutations > 0;
}

export async function installMakerRuntimeVersion(
  version: string,
  timeoutMs = 10 * 60_000,
  options?: { runtimeOnly?: boolean }
): Promise<unknown> {
  if (!VERSION_PATTERN.test(version)) throw new Error("invalid_maker_version");
  if (options?.runtimeOnly && (makerCliMutationInProgress() || makerRuntimeOnlyInstallRunning)) throw new Error("maker_cli_busy");
  const node = discoverNodeRuntime();
  // The official self verifier materializes and verifies the runtime without rewriting other IDEs' MCP registrations.
  const command = options?.runtimeOnly ? ["mcp", "verify"] : ["upgrade"];
  const launch = resolveNpmToolLaunch("npx", node.executable, [
    "-y", ...(options?.runtimeOnly ? [`--registry=${NPM_REGISTRY}`] : []),
    "--package", `${MAKER_PACKAGE}@${version}`, "taptap-maker", ...command, "--launcher", "self", "--json"
  ]);
  if (!launch) throw new Error("未找到 npx。请先安装带 npm 的 Node.js，再重试升级。");
  const cache = path.join(os.homedir(), ".taptap-maker", "cache", "npm");
  fs.mkdirSync(cache, { recursive: true });
  let stagingHome: string | undefined;
  try {
    if (options?.runtimeOnly) {
      const runtimeRoot = makerRuntimeRoot();
      fs.mkdirSync(runtimeRoot, { recursive: true });
      stagingHome = fs.mkdtempSync(path.join(fs.realpathSync(runtimeRoot), ".tapmakerwork-update-"));
      makerRuntimeOnlyInstallRunning = true;
    }
    const result = await new Promise<unknown>((resolve, reject) => {
      const child = spawn(launch.command, launch.args, {
        cwd: stagingHome ?? os.homedir(),
        shell: false,
        windowsHide: true,
        windowsVerbatimArguments: launch.windowsVerbatimArguments,
        env: {
          ...process.env,
          ...(stagingHome ? { TAPTAP_MAKER_HOME: stagingHome, TAPTAP_MAKER_LEGACY_NO_HANDOFF: "1" } : {}),
          npm_config_cache: cache,
          PATH: [path.dirname(node.executable), process.env.PATH].filter(Boolean).join(path.delimiter)
        },
        stdio: ["ignore", "pipe", "pipe"]
      });
      let stdout = "";
      let stderr = "";
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGTERM");
      }, timeoutMs);
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (value: string) => { stdout += value; });
      child.stderr.on("data", (value: string) => { stderr += value; });
      child.once("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.once("close", (code) => {
        clearTimeout(timer);
        if (timedOut) return reject(new Error("maker_upgrade_timeout"));
        if (code !== 0) return reject(new Error(stderr.trim() || stdout.trim() || `maker_upgrade_exit_${code}`));
        const lines = stdout.trim().split(/\r?\n/).filter(Boolean).reverse();
        for (const line of lines) {
          try { resolve(JSON.parse(line)); return; } catch { /* progress output can precede JSON */ }
        }
        resolve({ output: stdout.trim() });
      });
    });
    const payload = result as { ok?: boolean; error?: string } | undefined;
    if (payload?.ok === false) throw new Error(payload.error || "maker_upgrade_failed");
    if (stagingHome) {
      const stagedVersion = path.join(stagingHome, "mcp-runtime", version);
      if (payload?.ok !== true || !fs.existsSync(path.join(stagedVersion, "dist", "maker.js"))) {
        throw new Error("maker_verified_runtime_not_found");
      }
      // Staging is on the same filesystem; neither a partial copy nor an unverified version becomes selectable.
      const target = path.join(path.dirname(stagingHome), version);
      fs.renameSync(stagedVersion, target);
    }
    return result;
  } finally {
    if (stagingHome) {
      makerRuntimeOnlyInstallRunning = false;
      try { fs.rmSync(stagingHome, { recursive: true, force: true, maxRetries: 2 }); } catch { /* An orphaned staging directory is not selectable. */ }
    }
  }
}

function runMakerArgs(
  runtime: MakerRuntime,
  project: string | undefined,
  args: string[],
  timeoutMs: number,
  home?: string,
  extraEnv?: NodeJS.ProcessEnv
): Promise<unknown> {
  const readOnly = args[0] === "apps" || (args[0] === "preview" && (args[1] === "status" || args[1] === "logs"));
  if (!readOnly && makerRuntimeOnlyInstallRunning) return Promise.reject(new Error("Maker MCP 正在自动更新，请稍后重试。"));
  const env: NodeJS.ProcessEnv = { ...process.env, TAPTAP_MAKER_LEGACY_NO_HANDOFF: "1", ...extraEnv };
  if (home) env.TAPTAP_MAKER_HOME = home;
  const cliArgs = project ? [...args, "--target-dir", project, "--json"] : [...args, "--json"];
  return new Promise((resolve, reject) => {
    const child = spawn(runtime.node, [runtime.entry, ...cliArgs], {
      cwd: project || process.cwd(),
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      env
    });
    if (!readOnly) makerCliMutations += 1;
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill("SIGTERM"), timeoutMs);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (value: string) => { stdout += value; });
    child.stderr.on("data", (value: string) => { stderr += value; });
    child.once("error", reject);
    child.once("close", (code) => {
      if (!readOnly) makerCliMutations -= 1;
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(stderr.trim() || stdout.trim() || `maker_exit_${code}`));
        return;
      }
      try {
        resolve(JSON.parse(stdout.trim()));
        return;
      } catch {
        // Some Maker commands print progress before the JSON result.
      }
      const lines = stdout.trim().split(/\r?\n/).filter(Boolean).reverse();
      for (const line of lines) {
        try {
          resolve(JSON.parse(line));
          return;
        } catch {
          // Maker progress may precede its final JSON result.
        }
      }
      resolve({ output: stdout.trim() });
    });
  });
}

export function runMakerReadOnly(
  runtime: MakerRuntime,
  project: string,
  command: "status" | "logs",
  timeoutMs = 20_000,
  home?: string
): Promise<unknown> {
  return runMakerCommand(runtime, project, command, timeoutMs, home);
}

export function runMakerDoctor(runtime: MakerRuntime, project: string, timeoutMs = 45_000, home?: string): Promise<unknown> {
  return runMakerArgs(runtime, project, ["doctor"], timeoutMs, home);
}

export function runMakerBuild(runtime: MakerRuntime, project: string, timeoutMs = 10 * 60_000, home?: string): Promise<unknown> {
  return runMakerArgs(runtime, project, ["build"], timeoutMs, home);
}

export function runMakerQrcode(
  runtime: MakerRuntime,
  project: string,
  orientation?: "portrait" | "landscape",
  timeoutMs = 3 * 60_000,
  home?: string
): Promise<unknown> {
  const args = ["qrcode"];
  if (orientation === "portrait" || orientation === "landscape") {
    args.push("--confirmed-screen-orientation", orientation);
  }
  return runMakerArgs(runtime, project, args, timeoutMs, home);
}

export function runMakerApps(runtime: MakerRuntime, project: string, home: string, timeoutMs = 20_000): Promise<unknown> {
  return runMakerArgs(runtime, project, ["apps"], timeoutMs, home);
}

export async function runMakerLogin(runtime: MakerRuntime, project: string, home: string, timeoutMs = 10 * 60_000): Promise<unknown> {
  const override = createPrivateBrowserOverride();
  try {
    return await runMakerArgs(runtime, project, ["login"], timeoutMs, home, {
      PATH: `${override.pathDir}${path.delimiter}${process.env.PATH ?? ""}`
    });
  } finally {
    override.cleanup();
  }
}

export function readMakerProjectMeta(projectRoot: string): {
  title?: string | undefined;
  appId?: string | undefined;
  orientation?: string | undefined;
  publishStatus?: number | undefined;
  qrcodeUrl?: string | undefined;
  qrcodeGeneratedAt?: string | undefined;
} {
  try {
    const projectJson = path.join(projectRoot, ".project", "project.json");
    if (!fs.existsSync(projectJson)) return {};
    const parsed = JSON.parse(fs.readFileSync(projectJson, "utf8")) as {
      taptap_publish?: { title?: string; app_id?: number | string; screen_orientation?: string; publish_status?: number };
      test_qrcode?: { url?: string; generated_at?: string };
    };
    return {
      title: parsed.taptap_publish?.title,
      appId: parsed.taptap_publish?.app_id != null ? String(parsed.taptap_publish.app_id) : undefined,
      orientation: parsed.taptap_publish?.screen_orientation,
      publishStatus: parsed.taptap_publish?.publish_status,
      qrcodeUrl: parsed.test_qrcode?.url,
      qrcodeGeneratedAt: parsed.test_qrcode?.generated_at
    };
  } catch {
    return {};
  }
}

export function runMakerCommand(
  runtime: MakerRuntime,
  project: string,
  command: "start" | "stop" | "refresh" | "status" | "logs",
  timeoutMs = 60_000,
  home?: string
): Promise<unknown> {
  return runMakerArgs(runtime, project, ["preview", command], timeoutMs, home);
}

export function runMakerPreviewInstall(
  runtime: MakerRuntime,
  project: string,
  timeoutMs = 10 * 60_000,
  home?: string
): Promise<unknown> {
  return runMakerArgs(runtime, project, ["preview", "install"], timeoutMs, home);
}

/** Stop Maker local console server (needed when launcher fingerprint mismatches after upgrade). */
export function runMakerConsoleStop(
  runtime: MakerRuntime,
  timeoutMs = 30_000,
  home?: string
): Promise<unknown> {
  return runMakerArgs(runtime, undefined, ["console", "stop"], timeoutMs, home);
}

/** Open official local Maker Runtime console for the bound project (browser / desktop console UI). */
export function runMakerConsoleOpen(
  runtime: MakerRuntime,
  project: string,
  timeoutMs = 45_000,
  home?: string
): Promise<unknown> {
  return runMakerArgs(runtime, project, ["console", "open"], timeoutMs, home);
}

/**
 * Ensure current Maker home has a local UrhoX preview binary.
 * Preview homes are per-account; installing under another account does not help.
 */
export async function ensureMakerPreviewRuntimeInstalled(
  runtime: MakerRuntime,
  project: string,
  timeoutMs = 10 * 60_000,
  onProgress?: (message: string) => void,
  home?: string
): Promise<"ready" | "installed"> {
  try {
    const status = await runMakerCommand(runtime, project, "status", Math.min(timeoutMs, 20_000), home) as {
      install_state?: string;
      process_alive?: boolean | null;
    };
    if (status?.install_state === "ready") return "ready";
  } catch {
    // Status may fail on a fresh home; still try install.
  }

  onProgress?.("当前账号的本地预览 Runtime 未安装，正在自动 preview install（首次可能较久）…");
  try {
    await runMakerCommand(runtime, project, "stop", Math.min(timeoutMs, 30_000), home);
  } catch {
    // Best effort: Maker refuses install while a verified preview is still alive.
  }

  try {
    await runMakerPreviewInstall(runtime, project, timeoutMs, home);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    if (/Stop the verified preview before installing/i.test(detail)) {
      onProgress?.("安装前需先停止旧预览，正在 stop 后重试 install…");
      try {
        await runMakerCommand(runtime, project, "stop", Math.min(timeoutMs, 30_000), home);
      } catch {
        // continue
      }
      await runMakerPreviewInstall(runtime, project, timeoutMs, home);
    } else {
      throw error;
    }
  }
  onProgress?.("preview install 完成。");
  return "installed";
}

/** Extract Maker CLI JSON error payloads embedded in thrown Error.message / stdout. */
export function parseMakerCliFailure(raw: unknown): { ok: false; result?: string; error?: string; message: string } | undefined {
  const text = raw instanceof Error ? raw.message : typeof raw === "string" ? raw : "";
  if (!text.trim()) return undefined;
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return undefined;
  try {
    const parsed = JSON.parse(text.slice(start, end + 1)) as { ok?: boolean; result?: string; error?: string };
    if (parsed && parsed.ok === false) {
      const detail = typeof parsed.error === "string" ? parsed.error : text;
      return {
        ok: false,
        message: detail,
        error: detail,
        ...(typeof parsed.result === "string" ? { result: parsed.result } : {})
      };
    }
  } catch {
    // not JSON
  }
  return undefined;
}

export function isPreviewSupervisorUnreachable(raw: unknown): boolean {
  const text = raw instanceof Error ? raw.message : typeof raw === "string" ? raw : String(raw ?? "");
  return /Preview supervisor is unreachable/i.test(text)
    || /Process ownership is unverified/i.test(text)
    || /Previous preview ownership could not be verified/i.test(text);
}

/** Maker local UrhoX preview binary not installed yet (needs `preview install`). */
export function isPreviewRuntimeMissing(raw: unknown): boolean {
  if (raw && typeof raw === "object") {
    const value = raw as { install_state?: string; error?: string; message?: string };
    if (value.install_state === "missing") return true;
    if (typeof value.error === "string" && /Runtime is missing/i.test(value.error)) return true;
    if (typeof value.message === "string" && /Runtime is missing/i.test(value.message)) return true;
  }
  const text = raw instanceof Error ? raw.message : typeof raw === "string" ? raw : String(raw ?? "");
  return /Runtime is missing/i.test(text)
    || /install_state["']?\s*:\s*["']missing/i.test(text)
    || /taptap-maker preview install/i.test(text);
}

/** Console server was started by another Maker build/launcher fingerprint. */
export function isConsoleVersionConflict(raw: unknown): boolean {
  const text = raw instanceof Error ? raw.message : typeof raw === "string" ? raw : String(raw ?? "");
  if (raw && typeof raw === "object") {
    const value = raw as { error?: string; message?: string };
    if (typeof value.error === "string" && isConsoleVersionConflict(value.error)) return true;
    if (typeof value.message === "string" && isConsoleVersionConflict(value.message)) return true;
  }
  return /Another Maker version is serving the console/i.test(text)
    || /Stop that console before opening this version/i.test(text)
    || /older console requiring a token is still running/i.test(text);
}


export type ProcessPresence = "alive" | "missing" | "unknown";

/** Maker stores per-project preview state under ~/.taptap-maker/preview/<sha256(realpath)>. */
export function resolveMakerPreviewDirectory(projectRoot: string, makerHome = path.join(os.homedir(), ".taptap-maker")): string {
  const project = fs.realpathSync(projectRoot);
  return path.join(makerHome, "preview", createHash("sha256").update(project).digest("hex"));
}

/**
 * Same contract as Maker's processPresence, with a Windows tasklist fallback.
 * PID <= 0 means “no process registered” for recovery purposes.
 */
export function probeProcessPresence(pid: number): ProcessPresence {
  if (!Number.isInteger(pid) || pid <= 0) return "missing";
  try {
    process.kill(pid, 0);
    return "alive";
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return "missing";
  }
  if (process.platform === "win32") {
    const output = commandOutput("tasklist.exe", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"]);
    if (!output || /info:\s*no tasks/i.test(output) || /没有.*任务/i.test(output)) return "missing";
    if (new RegExp(`(^|,)"?${pid}"?(,|$)`).test(output.replace(/\s+/g, ""))) return "alive";
    if (output.includes(String(pid))) return "alive";
  }
  return "unknown";
}

function windowsProcessImageName(pid: number): string {
  if (process.platform !== "win32" || pid <= 0) return "";
  const output = commandOutput("tasklist.exe", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"]);
  if (!output || /info:\s*no tasks/i.test(output)) return "";
  const match = /^"([^"]+)"/.exec(output.trim());
  return match?.[1]?.toLowerCase() ?? "";
}

function looksLikeMakerPreviewProcess(pid: number): boolean {
  if (process.platform !== "win32") return true;
  const name = windowsProcessImageName(pid);
  if (!name) return false;
  return /^(node\.exe|urhoxruntime\.exe|powershell\.exe|pwsh\.exe|cmd\.exe)$/i.test(name);
}

export interface MakerPreviewSessionRecord {
  project_realpath?: string;
  state?: string;
  supervisor_pid?: number;
  runtime_pid?: number;
  session_id?: string;
  started_at?: string;
}

export interface RetireStalePreviewSessionResult {
  retired: boolean;
  reason: string;
  sessionPath?: string;
  supervisorPid?: number;
  runtimePid?: number;
}

/**
 * When Maker refuses start/stop because the control channel is dead but a session.json
 * still claims ownership, retire that record only if both recorded PIDs are gone
 * (or reused by an unrelated process on Windows). Never kill processes.
 */
export function retireStaleMakerPreviewSession(
  projectRoot: string,
  options?: { makerHome?: string; now?: number }
): RetireStalePreviewSessionResult {
  let project: string;
  try {
    project = fs.realpathSync(projectRoot);
  } catch {
    return { retired: false, reason: "project_unreadable" };
  }
  const previewDir = resolveMakerPreviewDirectory(project, options?.makerHome ?? path.join(os.homedir(), ".taptap-maker"));
  const sessionPath = path.join(previewDir, "session.json");
  if (!fs.existsSync(sessionPath)) return { retired: false, reason: "no_session", sessionPath };

  let record: MakerPreviewSessionRecord;
  try {
    record = JSON.parse(fs.readFileSync(sessionPath, "utf8")) as MakerPreviewSessionRecord;
  } catch {
    return { retired: false, reason: "session_unreadable", sessionPath };
  }
  if (record.project_realpath && record.project_realpath !== project) {
    return { retired: false, reason: "project_mismatch", sessionPath };
  }
  if (record.state === "stopped") {
    return { retired: false, reason: "already_stopped", sessionPath };
  }

  const supervisorPid = Number(record.supervisor_pid ?? 0);
  const runtimePid = Number(record.runtime_pid ?? 0);
  const supervisorPresence = probeProcessPresence(supervisorPid);
  const runtimePresence = probeProcessPresence(runtimePid);

  const supervisorSafe = supervisorPresence === "missing"
    || (supervisorPresence === "alive" && !looksLikeMakerPreviewProcess(supervisorPid));
  const runtimeSafe = runtimePresence === "missing"
    || (runtimePresence === "alive" && !looksLikeMakerPreviewProcess(runtimePid));

  if (!supervisorSafe || !runtimeSafe) {
    return {
      retired: false,
      reason: `pids_not_safe:supervisor=${supervisorPresence},runtime=${runtimePresence}`,
      sessionPath,
      supervisorPid,
      runtimePid
    };
  }

  const stamp = new Date(options?.now ?? Date.now()).toISOString().replace(/[:.]/g, "-");
  const retiredPath = path.join(previewDir, `session.json.retired.${stamp}`);
  try {
    fs.renameSync(sessionPath, retiredPath);
  } catch (error) {
    return {
      retired: false,
      reason: `rename_failed:${error instanceof Error ? error.message : String(error)}`,
      sessionPath,
      supervisorPid,
      runtimePid
    };
  }

  const lockPath = path.join(previewDir, "operation.lock");
  if (fs.existsSync(lockPath)) {
    try {
      const lock = JSON.parse(fs.readFileSync(lockPath, "utf8")) as { pid?: number };
      if (probeProcessPresence(Number(lock.pid ?? 0)) === "missing") fs.unlinkSync(lockPath);
    } catch {
      // Leave the lock alone when ownership cannot be confirmed.
    }
  }

  return {
    retired: true,
    reason: "session_retired",
    sessionPath: retiredPath,
    supervisorPid,
    runtimePid
  };
}

/**
 * Windows often leaves a stale preview session after antivirus/WMI launch races.
 * Maker then refuses start/stop until the dead supervisor record is cleared.
 * Also auto-runs `preview install` when the local UrhoX runtime is missing,
 * and auto-stops an incompatible Maker console when launcher fingerprints mismatch.
 * Recovery: install if missing → stop conflicting console → stop → retry start →
 * if still stuck, safely retire dead session.json → start again.
 */
export async function runMakerPreviewStartWithRecovery(
  runtime: MakerRuntime,
  project: string,
  timeoutMs = 60_000,
  onRecover?: (message: string) => void,
  home?: string
): Promise<unknown> {
  const looksFailed = (value: unknown) => {
    if (isPreviewSupervisorUnreachable(value) || isConsoleVersionConflict(value)) return true;
    if (value && typeof value === "object" && "ok" in value && (value as { ok?: boolean }).ok === false) {
      const text = JSON.stringify(value);
      return isPreviewSupervisorUnreachable(text) || isConsoleVersionConflict(text);
    }
    return false;
  };

  const attemptStart = async () => {
    try {
      const result = await runMakerCommand(runtime, project, "start", timeoutMs, home);
      if (isPreviewRuntimeMissing(result)) return { ok: false as const, result, missingRuntime: true as const };
      if (isConsoleVersionConflict(result)) return { ok: false as const, result, consoleConflict: true as const };
      if (!looksFailed(result)) return { ok: true as const, result };
      return { ok: false as const, result };
    } catch (error) {
      if (isPreviewRuntimeMissing(error)) return { ok: false as const, error, missingRuntime: true as const };
      if (isConsoleVersionConflict(error)) return { ok: false as const, error, consoleConflict: true as const };
      if (!isPreviewSupervisorUnreachable(error)) throw error;
      return { ok: false as const, error };
    }
  };

  const stopConflictingConsole = async () => {
    onRecover?.("检测到旧版 Maker Console 占用，正在自动 console stop 后重试…");
    const homes = new Set<string | undefined>([home, undefined]);
    try {
      const defaultHome = path.join(os.homedir(), ".taptap-maker");
      if (fs.existsSync(defaultHome)) homes.add(fs.realpathSync(defaultHome));
      const homesRoot = path.join(os.homedir(), ".tapmakerwork", "maker-homes");
      if (fs.existsSync(homesRoot)) {
        for (const entry of fs.readdirSync(homesRoot, { withFileTypes: true })) {
          if (entry.isDirectory() || entry.isSymbolicLink()) {
            homes.add(path.join(homesRoot, entry.name));
          }
        }
      }
    } catch {
      // Best-effort discovery only.
    }
    for (const candidate of homes) {
      try {
        await runMakerConsoleStop(runtime, Math.min(timeoutMs, 30_000), candidate);
      } catch {
        // Keep trying other homes; current start retry is the source of truth.
      }
    }
  };

  const installMissingRuntime = async () => {
    try {
      await ensureMakerPreviewRuntimeInstalled(
        runtime,
        project,
        Math.max(timeoutMs, 10 * 60_000),
        onRecover,
        home
      );
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      onRecover?.(`preview install 失败：${detail}`);
      throw new Error(
        [
          "自动安装 Maker 本地预览 Runtime 失败。",
          `账号 home：${home || "~/.taptap-maker"}`,
          "可手动执行：taptap-maker preview install --target-dir <项目绝对路径> --json",
          detail
        ].join("\n")
      );
    }
  };

  // Proactive: per-account home may lack Runtime even if another account already installed it.
  try {
    await ensureMakerPreviewRuntimeInstalled(
      runtime,
      project,
      Math.max(timeoutMs, 10 * 60_000),
      onRecover,
      home
    );
  } catch (error) {
    // Fall through to start; missing-runtime recovery below will retry install once more.
    onRecover?.(error instanceof Error ? error.message : String(error));
  }

  let first = await attemptStart();
  if (first.ok) return first.result;

  if ("missingRuntime" in first && first.missingRuntime) {
    await installMissingRuntime();
    first = await attemptStart();
    if (first.ok) return first.result;
    if ("missingRuntime" in first && first.missingRuntime) {
      if ("error" in first && first.error) throw first.error;
      return first.result;
    }
  }

  if ("consoleConflict" in first && first.consoleConflict) {
    await stopConflictingConsole();
    first = await attemptStart();
    if (first.ok) return first.result;
    if ("consoleConflict" in first && first.consoleConflict) {
      if ("error" in first && first.error) throw first.error;
      return first.result;
    }
  }

  onRecover?.("检测到预览 Supervisor 不可达（常见于 Windows 残留会话），正在 stop 后重试 start…");
  try {
    await runMakerCommand(runtime, project, "stop", Math.min(timeoutMs, 30_000), home);
  } catch {
    // stop may also fail with the same ownership message; continue recovery
  }

  const second = await attemptStart();
  if (second.ok) return second.result;

  if ("consoleConflict" in second && second.consoleConflict) {
    await stopConflictingConsole();
    const afterConsole = await attemptStart();
    if (afterConsole.ok) return afterConsole.result;
  }

  onRecover?.("stop 后仍不可达，正在安全退役已确认死亡的预览会话记录（不杀进程）…");
  const retired = retireStaleMakerPreviewSession(project, home ? { makerHome: home } : undefined);
  if (retired.retired) {
    onRecover?.(`已退役残留会话：${retired.sessionPath}`);
  } else {
    onRecover?.(`无法自动退役会话（${retired.reason}）。若 PID 仍存活请先在任务管理器结束 UrhoXRuntime / node。`);
  }

  const third = await attemptStart();
  if (third.ok) return third.result;
  if ("consoleConflict" in third && third.consoleConflict) {
    await stopConflictingConsole();
    const fourth = await attemptStart();
    if (fourth.ok) return fourth.result;
    if ("error" in fourth && fourth.error) throw fourth.error;
    return fourth.result;
  }
  if ("error" in third && third.error) throw third.error;
  return third.result;
}

export function formatMakerPreviewError(raw: unknown): string {
  const parsed = parseMakerCliFailure(raw);
  const detail = parsed?.error || (raw instanceof Error ? raw.message : String(raw ?? "unknown"));
  if (isPreviewRuntimeMissing(detail) || isPreviewRuntimeMissing(raw)) {
    return [
      "Maker 本地预览 Runtime 尚未安装（与顶部「Runtime 运行中」不是同一回事：那是 IDE 采集 Runtime）。",
      "预览 Runtime 按 Maker 账号 home 隔离；换账号后需要重新安装。",
      "IDE 会在当前账号下自动执行 preview install；请看 Runtime 日志里的安装进度。",
      `原始错误：${detail}`
    ].join("\n");
  }
  if (isConsoleVersionConflict(detail) || isConsoleVersionConflict(raw)) {
    return [
      "本机已有其它 Maker 版本在跑 Console（升级 / 换账号后指纹不匹配）。",
      "IDE 会自动执行 console stop 后重试启动预览。",
      "若仍失败，可手动运行：npx @taptap/maker console stop --json",
      `原始错误：${detail}`
    ].join("\n");
  }
  if (isPreviewSupervisorUnreachable(detail)) {
    return [
      "Maker 预览 Supervisor 不可达（Windows 常见：上次预览异常退出后会话残留，或杀毒/WMI 后台启动被拦截）。",
      "已自动尝试：stop 重试 → 退役确认死亡的 session.json → 再次 start。",
      "若仍失败，请在本机执行：",
      "1) 任务管理器结束 UrhoXRuntime / TapTap Maker Preview / 相关 node 进程",
      "2) 删除或重命名：%USERPROFILE%\\.taptap-maker\\preview\\<项目哈希>\\session.json",
      "3) 在项目目录运行：npx @taptap/maker preview stop --target-dir . --json",
      "4) 再运行：npx @taptap/maker preview start --target-dir . --json",
      "5) 若 supervisor 日志为空，检查杀毒软件是否拦截 Node/PowerShell 后台启动；仍不行可重启电脑后再开预览",
      `原始错误：${detail}`
    ].join("\n");
  }
  return detail;
}
