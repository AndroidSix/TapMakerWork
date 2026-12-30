import { app, BrowserWindow, clipboard, desktopCapturer, dialog, ipcMain, Menu, nativeImage, nativeTheme, Notification, powerMonitor, session, shell, systemPreferences, WebContentsView, type NativeImage } from "electron";
import { PREVIEW_IDLE_SECONDS, PreviewIdlePolicy, type IdlePreview } from "./preview-idle.js";
import electronUpdater, { type UpdateInfo } from "electron-updater";
import { execFile, spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runtimeViewportPoint, type RuntimeWindowBounds } from "./runtime-interaction.js";
import { createRendererRecovery } from "./renderer-recovery.js";
import { RuntimeFrameEncoder, type RuntimeCaptureOptions } from "./runtime-frame.js";
import { selectRuntimeWindow } from "./runtime-window.js";
import { chooseWindowsRuntimeWindow, parseWindowsSourceId, WindowsRuntime, type ListedWindow } from "./windows-runtime.js";
import { TelemetryController, formatDurationMs, type TelemetrySummary } from "./telemetry.js";
import { GAMEALGO_ADMIN_DASHBOARD_URL, GAMEALGO_DEFAULT_CLIENT_KEY, GAMEALGO_DOMESTIC_BASE_URL } from "./gamealgo-public.js";
import {
  loadAppUpdateManifest,
  nextSnoozeUntil,
  pickPlatformDownloadUrl,
  resolveUpdateReminder,
  type AppUpdateManifest,
  type UpdateReminder
} from "./app-update-manifest.js";
import { GITEE_LATEST_RELEASE_API, GITEE_RELEASES_URL, giteeReleaseDownloadBase, isVersionNewer, normalizeReleaseVersion, type GiteeRelease } from "./release-update.js";
import { bridgeExitMessage, isHttpsUrl, isWebUrl, safeExternalUrl } from "./url-guard.js";

const directory = path.dirname(fileURLToPath(import.meta.url));
const { autoUpdater } = electronUpdater;
// Electron 39+ enables macOS CoreAudio Tap for desktop capture by default.
// TapMakerWork only samples video thumbnails; opting out avoids making the
// window source list depend on an unrelated audio-capture Info.plist grant.
if (process.platform === "darwin") {
  app.commandLine.appendSwitch("disable-features", "MacCatapLoopbackAudioForScreenShare");
}
app.setName("TapMakerWork");
app.setAppUserModelId("com.androidsup.tapmakerwork");
const EULA_VERSION = "2026-09-21";
// GPU 合成默认开启。软件渲染下 Monaco、画布与预览全部走 CPU 光栅化，
// 会让功耗与内存显著上升；只有用户显式关闭时才降级。
const hardwareAccelerationAtLaunch = readDesktopSettings().hardwareAcceleration !== false;
if (!hardwareAccelerationAtLaunch) app.disableHardwareAcceleration();

const MAKER_CONSOLE_URL = "https://maker.taptap.cn/";
const DEVELOPER_CONSOLE_URL = "https://developer.taptap.cn/";

type TapConsoleSite = "maker" | "developer";

function consoleUrlForSite(site: TapConsoleSite): string {
  return site === "developer" ? DEVELOPER_CONSOLE_URL : MAKER_CONSOLE_URL;
}

function normalizeConsoleSite(value: unknown): TapConsoleSite {
  return value === "developer" ? "developer" : "maker";
}

let mainWindow: BrowserWindow | null = null;
let appQuitting = false;
let previewView: WebContentsView | null = null;
let makerConsoleView: WebContentsView | null = null;
let makerConsoleWindow: BrowserWindow | null = null;
let makerConsoleAccountId = "default";
/** 当前 WebContentsView 实际绑定的 session partition；与 accountId 脱钩，避免误复用旧视图。 */
let makerConsoleViewPartition = "";
let makerConsoleSite: TapConsoleSite = "maker";
let makerConsoleMode: "hidden" | "embedded" | "popout" = "hidden";
let bridgeProcess: ChildProcess | null = null;
const execFileAsync = promisify(execFile);
let windowsRuntime: WindowsRuntime | undefined;

function windowsBridge(): WindowsRuntime {
  if (!windowsRuntime) windowsRuntime = new WindowsRuntime();
  return windowsRuntime;
}

function runtimeViewportAspect(opts?: RuntimeCaptureOptions): number | undefined {
  const requestedWidth = Number(opts?.viewportWidth || 0);
  const requestedHeight = Number(opts?.viewportHeight || 0);
  if (Number.isFinite(requestedWidth) && Number.isFinite(requestedHeight) && requestedWidth > 0 && requestedHeight > 0) {
    return requestedWidth / requestedHeight;
  }
  return undefined;
}

function cropRuntimeFrame(frame: NativeImage, targetAspect: number): NativeImage {
  const size = frame.getSize();
  if (!size.width || !size.height || !Number.isFinite(targetAspect) || targetAspect <= 0) return frame;
  const rawAspect = size.width / Math.max(1, size.height);
  if (Math.abs(rawAspect - targetAspect) <= 0.003) return frame;
  if (rawAspect > targetAspect) {
    const width = Math.max(1, Math.round(size.height * targetAspect));
    return frame.crop({ x: Math.max(0, Math.round((size.width - width) / 2)), y: 0, width, height: size.height });
  }
  const height = Math.max(1, Math.round(size.width / targetAspect));
  return frame.crop({ x: 0, y: Math.max(0, size.height - height), width: size.width, height });
}

function windowsCaptureCandidates(windows: ListedWindow[]): { id: string; name: string }[] {
  return windows
    .filter((item) => !/^TapMakerWork$/i.test(item.title))
    .map((item) => ({ id: `win:${item.hwnd}`, name: item.title }));
}

const runtimeFrameEncoder = new RuntimeFrameEncoder();

async function captureOnWindows(opts?: RuntimeCaptureOptions) {
  const permission = "granted";
  let candidates: { id: string; name: string }[] = [];
  try {
    const windows = await windowsBridge().list();
    candidates = windowsCaptureCandidates(windows);
    const selected = chooseWindowsRuntimeWindow(
      windows,
      [opts?.projectName || "", opts?.projectTitle || ""],
      opts?.sourceId || "",
      runtimeViewportAspect(opts) ?? (opts?.orientation === "landscape" ? 16 / 9 : 9 / 16)
    );
    if (!selected) return { ok: false as const, error: "runtime_window_not_found", permission, candidates };
    const shot = await windowsBridge().capture(selected.hwnd, 1280, 1280);
    // Keep the real window aspect. Cropping to the 720x1280 design cuts a wider desktop Runtime.
    const frame = nativeImage.createFromBuffer(shot.png);
    if (shot.blank || frame.isEmpty()) return { ok: false as const, error: "runtime_frame_empty", permission, candidates };
    const frameSize = frame.getSize();
    const encoded = runtimeFrameEncoder.encode(`win:${selected.hwnd}:${frameSize.width}x${frameSize.height}`, frame, opts?.knownFrameId);
    return {
      ok: true as const,
      sourceId: `win:${selected.hwnd}`,
      sourceName: selected.title,
      ...encoded,
      width: frameSize.width,
      height: frameSize.height,
      permission,
      candidates
    };
  } catch (error) {
    return {
      ok: false as const,
      error: error instanceof Error ? error.message : String(error),
      permission,
      candidates
    };
  }
}

async function interactOnWindows(opts?: {
  sourceId?: string;
  normalizedX?: number;
  normalizedY?: number;
  viewportWidth?: number;
  viewportHeight?: number;
}) {
  const hwnd = parseWindowsSourceId(opts?.sourceId);
  const viewportWidth = Number(opts?.viewportWidth || 0);
  const viewportHeight = Number(opts?.viewportHeight || 0);
  if (!hwnd || viewportWidth <= 0 || viewportHeight <= 0) return { ok: false, error: "runtime_input_target_required" };
  try {
    const bounds = await windowsBridge().bounds(hwnd);
    if (bounds.width <= 0 || bounds.height <= 0) return { ok: false, error: "runtime_input_window_not_found" };
    const point = runtimeViewportPoint(
      { ...bounds, pid: 0 },
      viewportWidth / viewportHeight,
      Number(opts?.normalizedX || 0),
      Number(opts?.normalizedY || 0)
    );
    await windowsBridge().click(hwnd, point.x, point.y);
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  } finally {
    bringIdeToFront();
  }
}

let lastBringToFrontAt = 0;

/** 运行/预览报错时把 IDE 提到前台，避免用户盯着游戏窗错过失败提示。 */
function bringIdeToFront(force = false): { ok: boolean } {
  const now = Date.now();
  if (!force && now - lastBringToFrontAt < 1_500) return { ok: true };
  lastBringToFrontAt = now;
  const window = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
  if (!window) return { ok: false };
  try {
    if (process.platform === "darwin") {
      app.dock?.show();
      app.focus({ steal: true });
      app.dock?.bounce("informational");
    } else if (process.platform === "win32") {
      window.flashFrame(true);
    }
    if (window.isMinimized()) window.restore();
    window.show();
    window.moveTop();
    window.focus();
  } catch {
    // ignore focus races while quitting
  }
  return { ok: true };
}

type PermissionName = "screen" | "accessibility";
type PermissionValue = "granted" | "denied" | "restricted" | "not-determined" | "unavailable";
interface DesktopPermissionState {
  platform: NodeJS.Platform;
  packaged: boolean;
  stableIdentity: boolean;
  screen: PermissionValue;
  accessibility: PermissionValue;
  ready: boolean;
  /** 用户此前已确认过授权（持久化，跨重启与缓存清理有效）。 */
  acknowledged: boolean;
  /** 用户此前主动选择「稍后设置」（持久化）。 */
  dismissed: boolean;
}

type UpdatePhase = "idle" | "checking" | "available" | "up-to-date" | "downloading" | "downloaded" | "error" | "unconfigured";
interface DesktopUpdateState {
  phase: UpdatePhase;
  currentVersion: string;
  availableVersion?: string | undefined;
  percent?: number | undefined;
  transferred?: number | undefined;
  total?: number | undefined;
  message?: string | undefined;
  releaseUrl?: string | undefined;
  downloadUrl?: string | undefined;
  siteUrl?: string | undefined;
  title?: string | undefined;
  notes?: string[] | undefined;
  links?: Array<{ label: string; url: string }> | undefined;
  reminder?: UpdateReminder | undefined;
  source?: AppUpdateManifest["source"] | "gitee-release" | undefined;
  force?: boolean | undefined;
  packaged: boolean;
}

let updateState: DesktopUpdateState = {
  phase: "idle",
  currentVersion: app.getVersion(),
  packaged: app.isPackaged
};
let updateConfigured = false;
let updaterReleaseReady = false;
let updateCheckTimer: NodeJS.Timeout | undefined;

function startUpdateCheckTimer(): void {
  if (updateCheckTimer) return;
  updateCheckTimer = setInterval(() => void checkForDesktopUpdates(true), 30 * 60_000);
}

function stopUpdateCheckTimer(): void {
  if (updateCheckTimer) clearInterval(updateCheckTimer);
  updateCheckTimer = undefined;
}

function desktopLog(message: string): void {
  try {
    const logDirectory = app.getPath("logs");
    fs.mkdirSync(logDirectory, { recursive: true });
    fs.appendFileSync(path.join(logDirectory, "desktop.log"), `${new Date().toISOString()} ${message}\n`, "utf8");
  } catch {
    // Logging must never prevent the desktop shell from starting.
  }
}

desktopLog(`main loaded packaged=${app.isPackaged} ready=${app.isReady()}`);
app.once("ready", () => desktopLog("ready event received"));

let stablePermissionIdentity: boolean | undefined;

function permissionState(): DesktopPermissionState {
  const settings = readDesktopSettings();
  const acknowledged = Boolean(settings.permissionsAcknowledgedAt);
  const dismissed = Boolean(settings.permissionsDismissedAt);
  stablePermissionIdentity ??= (() => {
    if (!app.isPackaged) return false;
    if (process.platform !== "darwin") return true;
    const result = spawnSync("/usr/bin/codesign", ["-dv", "--verbose=4", app.getPath("exe")], { encoding: "utf8", windowsHide: true });
    const details = `${result.stdout || ""}\n${result.stderr || ""}`;
    return result.status === 0 && !/flags=.*adhoc/i.test(details) && !/TeamIdentifier=not set/i.test(details);
  })();
  const stableIdentity = stablePermissionIdentity;
  if (process.platform !== "darwin") {
    return { platform: process.platform, packaged: app.isPackaged, stableIdentity, screen: "granted", accessibility: "granted", ready: true, acknowledged, dismissed };
  }
  const screen = systemPreferences.getMediaAccessStatus("screen") as PermissionValue;
  const accessibility = systemPreferences.isTrustedAccessibilityClient(false) ? "granted" : "denied";
  return {
    platform: process.platform,
    packaged: app.isPackaged,
    stableIdentity,
    screen,
    accessibility,
    ready: screen === "granted" && accessibility === "granted",
    acknowledged,
    dismissed
  };
}

function sendPermissionState(): DesktopPermissionState {
  const state = permissionState();
  mainWindow?.webContents.send("tapmakerwork:permissions-changed", state);
  return state;
}

function sendUpdateState(patch: Partial<DesktopUpdateState> = {}): DesktopUpdateState {
  updateState = { ...updateState, ...patch, currentVersion: app.getVersion(), packaged: app.isPackaged };
  mainWindow?.webContents.send("tapmakerwork:update-state", updateState);
  return updateState;
}

function updateSettingsFile(): string {
  return path.join(app.getPath("userData"), "desktop-settings.json");
}

interface DesktopSettings {
  hardwareAcceleration?: boolean | undefined;
  idlePreviewStop?: boolean | undefined;
  eulaAcceptedVersion?: string | undefined;
  eulaAcceptedAt?: string | undefined;
  telemetryEnabled?: boolean | undefined;
  gamealgoGameKey?: string | undefined;
  mutedUpdateVersion?: string | undefined;
  snoozeUpdateUntil?: number | undefined;
  /** 用户已在引导里确认过授权；与 TCC 实时状态分开存，避免 localStorage 被清后重复弹窗。 */
  permissionsAcknowledgedAt?: string | undefined;
  /** 用户主动点了「稍后设置」；只应被用户重新打开引导时清除。 */
  permissionsDismissedAt?: string | undefined;
}

let telemetry: TelemetryController | undefined;

function telemetryEnabledSetting(settings = readDesktopSettings()): boolean {
  return settings.telemetryEnabled !== false;
}

function readProjectClientKeyFile(): string | undefined {
  const candidates = [
    path.join(process.cwd(), ".gamealgo", "client-key"),
    path.join(app.getAppPath(), ".gamealgo", "client-key"),
    path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", ".gamealgo", "client-key")
  ];
  for (const file of candidates) {
    try {
      const value = fs.readFileSync(file, "utf8").trim();
      if (value.startsWith("ga_live_")) return value;
    } catch {
      // try next
    }
  }
  return undefined;
}

function resolveGameAlgoClientKey(settings = readDesktopSettings()): string {
  const fromSettings = settings.gamealgoGameKey?.trim();
  if (fromSettings?.startsWith("ga_live_")) return fromSettings;
  const fromEnv = process.env.TAPMAKERWORK_GAMEALGO_KEY?.trim();
  if (fromEnv?.startsWith("ga_live_")) return fromEnv;
  return readProjectClientKeyFile() || GAMEALGO_DEFAULT_CLIENT_KEY;
}

function ensureTelemetry(): TelemetryController {
  if (telemetry) return telemetry;
  const settings = readDesktopSettings();
  telemetry = new TelemetryController({
    userDataPath: app.getPath("userData"),
    enabled: telemetryEnabledSetting(settings),
    onSessionEnd: (payload) => {
      mainWindow?.webContents.send("tapmakerwork:telemetry-session-end", payload);
    }
  });
  return telemetry;
}

function enrichTelemetrySummary(summary: TelemetrySummary) {
  const key = resolveGameAlgoClientKey();
  return {
    ...summary,
    sessionLabel: formatDurationMs(summary.sessionMs),
    activeLabel: formatDurationMs(summary.activeMs),
    lifetimeActiveLabel: formatDurationMs(summary.lifetimeActiveMs),
    lifetimeSessionLabel: formatDurationMs(summary.lifetimeSessionMs),
    gameKey: key,
    gameKeyConfigured: key.startsWith("ga_live_"),
    baseUrl: GAMEALGO_DOMESTIC_BASE_URL,
    dashboardUrl: GAMEALGO_ADMIN_DASHBOARD_URL
  };
}

function readDesktopSettings(): DesktopSettings {
  try {
    return JSON.parse(fs.readFileSync(updateSettingsFile(), "utf8")) as DesktopSettings;
  } catch {
    return {};
  }
}

function writeDesktopSettings(patch: Partial<DesktopSettings>): void {
  const settings = { ...readDesktopSettings(), ...patch };
  fs.mkdirSync(path.dirname(updateSettingsFile()), { recursive: true });
  fs.writeFileSync(updateSettingsFile(), `${JSON.stringify(settings, null, 2)}\n`, "utf8");
}

function updateErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  const firstLine = raw.split(/\r?\n/, 1)[0]?.trim() || "更新服务暂时不可用";
  return firstLine.length > 240 ? `${firstLine.slice(0, 237)}…` : firstLine;
}

function configureUpdater(): DesktopUpdateState {
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.allowPrerelease = false;
  updateConfigured = true;
  return sendUpdateState({
    phase: "idle",
    releaseUrl: GITEE_RELEASES_URL,
    reminder: "hidden",
    message: "版本比对读取仓库 version.json；安装包引导至对应平台下载链接"
  });
}

function updatePreferenceState(): { mutedVersion?: string; snoozeUntil?: number } {
  const settings = readDesktopSettings();
  return {
    ...(settings.mutedUpdateVersion ? { mutedVersion: settings.mutedUpdateVersion } : {}),
    ...(typeof settings.snoozeUpdateUntil === "number" ? { snoozeUntil: settings.snoozeUpdateUntil } : {})
  };
}

function emitUpdatePromptIfNeeded(state: DesktopUpdateState, silent: boolean): void {
  if (state.phase !== "available") return;
  if (silent && state.reminder !== "show") return;
  mainWindow?.webContents.send("tapmakerwork:update-prompt", state);
}

async function checkForDesktopUpdates(silent = false): Promise<DesktopUpdateState> {
  if (!updateConfigured) return configureUpdater();
  if (!silent) {
    sendUpdateState({
      phase: "checking",
      message: undefined,
      percent: undefined,
      availableVersion: undefined,
      notes: undefined,
      links: undefined,
      title: undefined,
      reminder: "hidden"
    });
  }
  try {
    const manifest = await loadAppUpdateManifest(!silent);
    const availableVersion = normalizeReleaseVersion(manifest.latest);
    const releaseUrl = safeExternalUrl(manifest.downloads.page || manifest.downloads.githubPage, GITEE_RELEASES_URL);
    const downloadUrl = safeExternalUrl(pickPlatformDownloadUrl(manifest.downloads), releaseUrl);
    const siteUrl = isHttpsUrl(manifest.downloads.site) ? manifest.downloads.site : undefined;
    const prefs = updatePreferenceState();
    const reminder = resolveUpdateReminder({
      currentVersion: app.getVersion(),
      latestVersion: availableVersion,
      force: manifest.force,
      ...prefs
    });

    if (!isVersionNewer(availableVersion, app.getVersion())) {
      return sendUpdateState({
        phase: "up-to-date",
        availableVersion,
        releaseUrl,
        downloadUrl,
        siteUrl,
        title: manifest.title,
        notes: manifest.notes,
        links: manifest.links,
        reminder: "hidden",
        source: manifest.source,
        force: manifest.force,
        percent: undefined,
        message: silent ? undefined : "当前已是最新版本"
      });
    }

    const state = sendUpdateState({
      phase: "available",
      availableVersion,
      releaseUrl,
      downloadUrl,
      siteUrl,
      title: manifest.title,
      notes: manifest.notes,
      links: manifest.links,
      reminder,
      source: manifest.source,
      force: manifest.force,
      percent: 0,
      message: reminder === "muted"
        ? `已设置不再提醒 ${availableVersion}`
        : reminder === "snoozed"
          ? `已暂不更新 ${availableVersion}，稍后会再提醒`
          : `发现新版本 ${availableVersion}，可前往下载安装包`
    });
    emitUpdatePromptIfNeeded(state, silent);

    if (app.isPackaged) {
      updaterReleaseReady = false;
      try {
        const response = await fetch(GITEE_LATEST_RELEASE_API, {
          headers: { accept: "application/json", "user-agent": `TapMakerWork/${app.getVersion()}` },
          signal: AbortSignal.timeout(8_000)
        });
        if (response.ok) {
          const release = await response.json() as GiteeRelease;
          if (normalizeReleaseVersion(release.tag_name || "") === availableVersion) {
            autoUpdater.setFeedURL({ provider: "generic", url: giteeReleaseDownloadBase(release.tag_name) });
            try {
              await autoUpdater.checkForUpdates();
            } catch {
              updaterReleaseReady = false;
            }
          }
        }
      } catch {
        updaterReleaseReady = false;
      }
    } else {
      updaterReleaseReady = false;
    }
    return updateState;
  } catch (error) {
    return sendUpdateState({ phase: "error", releaseUrl: GITEE_RELEASES_URL, reminder: "hidden", message: updateErrorMessage(error) });
  }
}

function installUpdaterEvents(): void {
  autoUpdater.on("checking-for-update", () => sendUpdateState({ phase: "checking", message: undefined }));
  autoUpdater.on("update-available", (info: UpdateInfo) => {
    updaterReleaseReady = true;
    sendUpdateState({ phase: "available", availableVersion: info.version, percent: 0, message: undefined });
  });
  autoUpdater.on("update-not-available", (info: UpdateInfo) => {
    updaterReleaseReady = false;
    sendUpdateState({ phase: "up-to-date", availableVersion: info.version, percent: undefined, message: "当前已是最新版本" });
  });
  autoUpdater.on("download-progress", (progress) => sendUpdateState({
    phase: "downloading",
    percent: Math.max(0, Math.min(100, progress.percent)),
    transferred: progress.transferred,
    total: progress.total,
    message: undefined
  }));
  autoUpdater.on("update-downloaded", (info: UpdateInfo) => sendUpdateState({ phase: "downloaded", availableVersion: info.version, percent: 100, message: "更新已下载，重启后生效" }));
  autoUpdater.on("error", (error) => {
    updaterReleaseReady = false;
    sendUpdateState({ phase: "error", message: updateErrorMessage(error) });
  });
}

const BRIDGE_START_TIMEOUT_MS = 20_000;
const BRIDGE_MAX_AUTO_RESTARTS = 3;
let bridgeStopping = false;
let bridgeAutoRestarts = 0;

function stopPackagedBridge(): void {
  bridgeStopping = true;
  bridgeProcess?.kill();
  bridgeProcess = null;
}

async function startPackagedBridge(): Promise<void> {
  if (!app.isPackaged) return;
  bridgeStopping = false;
  const bridgeEntry = path.join(process.resourcesPath, "bridge", "index.mjs");
  await new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, [bridgeEntry], {
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: "1",
        TAPMAKERWORK_PACKAGED: "1",
        TAPMAKERWORK_APP_ROOT: app.getAppPath(),
        TAPMAKERWORK_OUTPUTS_DIR: path.join(app.getPath("documents"), "TapMakerWork", "outputs")
      },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true
    });
    bridgeProcess = child;
    let ready = false;
    let settled = false;
    let stdoutTail = "";
    let stderrTail = "";
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error); else resolve();
    };
    const timer = setTimeout(() => {
      child.kill();
      finish(new Error(`Bridge 在 ${BRIDGE_START_TIMEOUT_MS / 1000} 秒内没有启动完成。${stderrTail.trim() ? `\n\n${stderrTail.trim().split(/\r?\n/).slice(-3).join("\n")}` : ""}`));
    }, BRIDGE_START_TIMEOUT_MS);
    child.once("error", (error) => finish(error));
    child.once("exit", (code) => {
      if (bridgeProcess === child) bridgeProcess = null;
      if (!ready) {
        finish(new Error(bridgeExitMessage(code, stderrTail)));
        return;
      }
      if (!bridgeStopping) void recoverCrashedBridge(code, stderrTail);
    });
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    // 日志可能被拆成多个 chunk，拼接后再匹配，避免 "Bridge listening" 被截断时误判超时
    child.stdout?.on("data", (message: string) => {
      stdoutTail = `${stdoutTail}${message}`.slice(-4_096);
      if (!ready && stdoutTail.includes("Bridge listening")) {
        ready = true;
        finish();
      }
    });
    child.stderr?.on("data", (message: string) => {
      stderrTail = `${stderrTail}${message}`.slice(-4_096);
      process.stderr.write(message);
    });
  });
}

async function recoverCrashedBridge(code: number | null, stderrTail: string): Promise<void> {
  desktopLog(`bridge exited unexpectedly: ${code}`);
  if (bridgeAutoRestarts >= BRIDGE_MAX_AUTO_RESTARTS) {
    dialog.showErrorBox("TapMakerWork Bridge 已停止", `${bridgeExitMessage(code, stderrTail)}\n\n已连续自动重启 ${BRIDGE_MAX_AUTO_RESTARTS} 次仍失败，请重启 TapMakerWork。`);
    return;
  }
  bridgeAutoRestarts += 1;
  try {
    await startPackagedBridge();
    desktopLog(`bridge restarted (${bridgeAutoRestarts}/${BRIDGE_MAX_AUTO_RESTARTS})`);
  } catch (error) {
    dialog.showErrorBox("TapMakerWork Bridge 重启失败", error instanceof Error ? error.message : String(error));
  }
}

const runtimeWindowBoundsScript = `
ObjC.import("Foundation");
ObjC.import("CoreGraphics");
ObjC.bindFunction("CGWindowListCopyWindowInfo", ["id", ["uint32", "uint32"]]);
function run(argv) {
  const windowId = Number(argv[0]);
  const windows = ObjC.deepUnwrap($.CGWindowListCopyWindowInfo($.kCGWindowListOptionIncludingWindow, windowId));
  const target = windows.find((item) => Number(item.kCGWindowNumber) === windowId);
  if (!target || !target.kCGWindowBounds) return "";
  return JSON.stringify({
    pid: Number(target.kCGWindowOwnerPID),
    x: Number(target.kCGWindowBounds.X),
    y: Number(target.kCGWindowBounds.Y),
    width: Number(target.kCGWindowBounds.Width),
    height: Number(target.kCGWindowBounds.Height)
  });
}`;

const runtimeActivateScript = `
ObjC.import("AppKit");
function run(argv) {
  const running = $.NSRunningApplication.runningApplicationWithProcessIdentifier(Number(argv[0]));
  if (!running || !running.processIdentifier) throw new Error("runtime_input_process_not_found");
  running.activateWithOptions(3);
  return "ok";
}`;

const runtimeMouseEventScript = `
ObjC.import("CoreGraphics");
ObjC.bindFunction("CGPreflightPostEventAccess", ["bool", []]);
function run(argv) {
  if (!$.CGPreflightPostEventAccess()) throw new Error("runtime_input_accessibility_permission_required");
  const x = Number(argv[0]);
  const y = Number(argv[1]);
  const current = $.CGEventGetLocation($.CGEventCreate(null));
  delay(0.08);
  const point = $.CGPointMake(x, y);
  for (const kind of [$.kCGEventMouseMoved, $.kCGEventLeftMouseDown, $.kCGEventLeftMouseUp]) {
    const event = $.CGEventCreateMouseEvent(null, kind, point, $.kCGMouseButtonLeft);
    $.CGEventPost($.kCGHIDEventTap, event);
    delay(0.045);
  }
  const restore = $.CGEventCreateMouseEvent(null, $.kCGEventMouseMoved, current, $.kCGMouseButtonLeft);
  $.CGEventPost($.kCGHIDEventTap, restore);
  return "ok";
}`;

async function resolveRuntimeWindowBounds(sourceId: string): Promise<RuntimeWindowBounds | undefined> {
  if (process.platform !== "darwin") return undefined;
  const windowId = Number(/^window:(\d+)/.exec(sourceId)?.[1]);
  if (!Number.isFinite(windowId) || windowId <= 0) return undefined;
  const { stdout } = await execFileAsync("/usr/bin/osascript", ["-l", "JavaScript", "-e", runtimeWindowBoundsScript, String(windowId)], { timeout: 2_000 });
  const parsed = JSON.parse(stdout.trim() || "null") as RuntimeWindowBounds | null;
  if (!parsed || ![parsed.pid, parsed.x, parsed.y, parsed.width, parsed.height].every(Number.isFinite) || parsed.width <= 0 || parsed.height <= 0) return undefined;
  return parsed;
}

function ensurePreviewView(): { view: WebContentsView; window: BrowserWindow } | { error: string } {
  const window = mainWindow && !mainWindow.isDestroyed() ? mainWindow : BrowserWindow.getAllWindows()[0];
  if (!window) return { error: "window_unavailable" };
  if (!previewView) {
    previewView = new WebContentsView({
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        partition: "persist:tapmakerwork-preview"
      }
    });
    previewView.webContents.setWindowOpenHandler(({ url }) => {
      if (isHttpsUrl(url)) void shell.openExternal(url);
      return { action: "deny" };
    });
    previewView.webContents.on("will-navigate", (event, url) => {
      if (!isWebUrl(url)) event.preventDefault();
    });
    window.contentView.addChildView(previewView);
  }
  previewView.setVisible(false);
  return { view: previewView, window };
}

function destroyPreviewView(): void {
  const view = previewView;
  previewView = null;
  if (!view) return;
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.contentView.removeChildView(view);
  if (view.webContents.isDestroyed()) return;
  try {
    view.webContents.close();
  } catch {
    // already closing
  }
}

function resetEmbeddedViews(): void {
  destroyPreviewView();
  if (makerConsoleMode !== "popout") {
    destroyMakerConsoleView();
    makerConsoleMode = "hidden";
  }
}

function createWindow(): void {
  const window = new BrowserWindow({
    width: 1600,
    height: 1000,
    minWidth: 980,
    minHeight: 720,
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#19191b" : "#f0f0f2",
    titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "default",
    ...(process.platform === "darwin" ? { trafficLightPosition: { x: 16, y: 18 } } : {}),
    webPreferences: {
      preload: path.join(directory, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  mainWindow = window;
  const loadStudio = () => {
    if (app.isPackaged) {
      return window.loadFile(path.join(app.getAppPath(), "apps", "studio", "dist", "index.html"), { query: { desktop: process.platform } });
    }
    const studioUrl = new URL(process.env.TAPMAKERWORK_STUDIO_URL || "http://127.0.0.1:4173");
    studioUrl.searchParams.set("desktop", process.platform);
    return window.loadURL(studioUrl.toString());
  };
  const canRecover = () => !appQuitting && !window.isDestroyed();
  const recoverRenderer = createRendererRecovery({
    canRecover,
    reload: () => {
      resetEmbeddedViews();
      return loadStudio();
    },
    showFailure: async () => {
      await dialog.showMessageBox(window, {
        type: "error",
        message: "TapMakerWork 界面暂时无法恢复",
        detail: "请关闭窗口后重新打开 TapMakerWork。尚未保存的修改可能无法恢复。",
        buttons: ["关闭窗口"]
      });
      if (canRecover()) window.close();
    },
    log: desktopLog
  });
  window.webContents.on("render-process-gone", (_event, details) => { void recoverRenderer(details); });
  window.webContents.on("will-navigate", (event, url) => {
    const localStudio = app.isPackaged ? pathToFileURL(path.join(app.getAppPath(), "apps", "studio", "dist")).href : "http://127.0.0.1:4173";
    if (!url.startsWith(localStudio)) event.preventDefault();
  });
  window.webContents.session.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (isHttpsUrl(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  window.on("focus", () => ensureTelemetry().setFocused(true));
  window.on("blur", () => ensureTelemetry().setFocused(false));
  window.on("closed", () => {
    mainWindow = null;
    resetEmbeddedViews();
  });
  void loadStudio().catch((error: unknown) => desktopLog("loading Studio failed: " + String(error)));
}

ipcMain.handle("tapmakerwork:permissions-get", () => permissionState());
ipcMain.handle("tapmakerwork:permissions-acknowledge", () => {
  writeDesktopSettings({ permissionsAcknowledgedAt: new Date().toISOString(), permissionsDismissedAt: undefined });
  return sendPermissionState();
});
ipcMain.handle("tapmakerwork:permissions-dismiss", () => {
  writeDesktopSettings({ permissionsDismissedAt: new Date().toISOString() });
  return sendPermissionState();
});
ipcMain.handle("tapmakerwork:permissions-reopen", () => {
  writeDesktopSettings({ permissionsDismissedAt: undefined });
  return sendPermissionState();
});
ipcMain.handle("tapmakerwork:bring-to-front", () => bringIdeToFront(true));
ipcMain.handle("tapmakerwork:clipboard-write", (_event, value: unknown) => {
  if (typeof value !== "string" || !value) return { ok: false, error: "clipboard_text_empty" };
  if (Buffer.byteLength(value, "utf8") > 5 * 1024 * 1024) return { ok: false, error: "clipboard_text_too_large" };
  clipboard.writeText(value);
  return { ok: true };
});
ipcMain.handle("tapmakerwork:permissions-request", async (_event, permission: PermissionName) => {
  if (process.platform !== "darwin") return permissionState();
  if (permission === "accessibility") {
    systemPreferences.isTrustedAccessibilityClient(true);
  } else if (permission === "screen") {
    if (systemPreferences.getMediaAccessStatus("screen") === "not-determined") {
      try {
        await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width: 1, height: 1 } });
      } catch (error) {
        desktopLog(`Initial screen permission request: ${String(error)}`);
      }
    }
    if (systemPreferences.getMediaAccessStatus("screen") !== "granted") {
      await shell.openExternal("x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture");
    }
  }
  return sendPermissionState();
});
ipcMain.handle("tapmakerwork:permissions-open", async (_event, permission: PermissionName) => {
  if (process.platform === "darwin") {
    const pane = permission === "screen" ? "Privacy_ScreenCapture" : "Privacy_Accessibility";
    await shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${pane}`);
  }
  return permissionState();
});
ipcMain.handle("tapmakerwork:permissions-reset", async (_event, permission: PermissionName) => {
  if (process.platform !== "darwin") return permissionState();
  if (!app.isPackaged) throw new Error("开发模式不支持自动重置 Electron 的授权，请在 macOS 系统设置中手动处理。");
  if (permission !== "screen" && permission !== "accessibility") throw new Error("无效的权限类型。");
  const service = permission === "screen" ? "ScreenCapture" : "Accessibility";
  try {
    await execFileAsync("/usr/bin/tccutil", ["reset", service, "com.androidsup.tapmakerwork"]);
  } catch (error) {
    desktopLog(`Permission reset failed for ${service}: ${String(error)}`);
    throw new Error("macOS 未能仅重置 TapMakerWork 的授权。请在系统设置中移除旧的 TapMakerWork 条目，再重新授权。");
  }
  return sendPermissionState();
});
ipcMain.handle("tapmakerwork:app-restart", () => {
  // app.exit 不会触发 before-quit，必须先停 Bridge，否则旧进程占着端口让新实例启动失败
  stopPackagedBridge();
  windowsRuntime?.close();
  windowsRuntime = undefined;
  app.relaunch();
  app.exit(0);
});
ipcMain.handle("tapmakerwork:hardware-get", () => {
  const enabled = readDesktopSettings().hardwareAcceleration !== false;
  return {
    enabled,
    active: hardwareAccelerationAtLaunch,
    restartRequired: enabled !== hardwareAccelerationAtLaunch
  };
});
ipcMain.handle("tapmakerwork:hardware-set", (_event, enabled: boolean) => {
  writeDesktopSettings({ hardwareAcceleration: Boolean(enabled) });
  return {
    enabled: Boolean(enabled),
    active: hardwareAccelerationAtLaunch,
    restartRequired: Boolean(enabled) !== hardwareAccelerationAtLaunch
  };
});
ipcMain.handle("tapmakerwork:legal-get", () => {
  const settings = readDesktopSettings();
  return {
    version: EULA_VERSION,
    accepted: settings.eulaAcceptedVersion === EULA_VERSION,
    acceptedAt: settings.eulaAcceptedAt
  };
});
ipcMain.handle("tapmakerwork:legal-accept", () => {
  const acceptedAt = new Date().toISOString();
  writeDesktopSettings({ eulaAcceptedVersion: EULA_VERSION, eulaAcceptedAt: acceptedAt });
  return { version: EULA_VERSION, accepted: true, acceptedAt };
});
ipcMain.handle("tapmakerwork:legal-decline", () => {
  setImmediate(() => app.quit());
  return { accepted: false, closing: true };
});

ipcMain.handle("tapmakerwork:telemetry-get", () => enrichTelemetrySummary(ensureTelemetry().summary()));
ipcMain.handle("tapmakerwork:telemetry-set-enabled", (_event, enabled: boolean) => {
  writeDesktopSettings({ telemetryEnabled: Boolean(enabled) });
  return enrichTelemetrySummary(ensureTelemetry().setEnabled(Boolean(enabled)));
});

ipcMain.handle("tapmakerwork:update-get", () => updateState);
ipcMain.handle("tapmakerwork:update-check", () => checkForDesktopUpdates(false));
ipcMain.handle("tapmakerwork:update-download", async () => {
  if (updateState.phase !== "available" && updateState.phase !== "downloaded") return updateState;
  const target = safeExternalUrl(updateState.downloadUrl || updateState.releaseUrl, GITEE_RELEASES_URL);
  if (!app.isPackaged || !updaterReleaseReady) {
    await shell.openExternal(target);
    return sendUpdateState({ message: "已打开对应平台安装包下载页，请安装后重启应用" });
  }
  sendUpdateState({ phase: "downloading", percent: 0 });
  try {
    await autoUpdater.downloadUpdate();
    return updateState;
  } catch (error) {
    await shell.openExternal(target);
    return sendUpdateState({
      phase: "available",
      message: `自动下载不可用，已改为打开下载页：${updateErrorMessage(error)}`
    });
  }
});
ipcMain.handle("tapmakerwork:update-restart", () => {
  if (updateState.phase === "downloaded") autoUpdater.quitAndInstall(false, true);
  return updateState;
});
ipcMain.handle("tapmakerwork:update-snooze", () => {
  if (updateState.force) return sendUpdateState({ reminder: "show", message: "该版本为强制更新，无法暂缓，请尽快安装" });
  const until = nextSnoozeUntil();
  writeDesktopSettings({ snoozeUpdateUntil: until });
  const state = sendUpdateState({
    reminder: "snoozed",
    message: updateState.availableVersion
      ? `已暂不更新 ${updateState.availableVersion}，24 小时内不再弹窗`
      : "已暂不更新，24 小时内不再弹窗"
  });
  return state;
});
ipcMain.handle("tapmakerwork:update-mute", () => {
  if (updateState.force) return sendUpdateState({ reminder: "show", message: "该版本为强制更新，无法关闭提醒，请尽快安装" });
  const version = updateState.availableVersion || "";
  writeDesktopSettings({
    mutedUpdateVersion: version || undefined,
    snoozeUpdateUntil: undefined
  });
  return sendUpdateState({
    reminder: version ? "muted" : "hidden",
    message: version ? `已设置不再提醒 ${version}；有更新的版本时仍会通知` : "已关闭本次提醒"
  });
});
ipcMain.handle("tapmakerwork:update-open-site", async () => {
  const target = safeExternalUrl(updateState.siteUrl || updateState.releaseUrl, GITEE_RELEASES_URL);
  await shell.openExternal(target);
  return updateState;
});

async function chooseProject(window: BrowserWindow): Promise<string | undefined> {
  const result = await dialog.showOpenDialog(window, {
    title: "打开 TapTap Maker 项目",
    buttonLabel: "打开项目",
    properties: ["openDirectory", "createDirectory"]
  });
  return result.canceled ? undefined : result.filePaths[0];
}

ipcMain.handle("tapmakerwork:choose-project", async (event) => {
  const window = BrowserWindow.fromWebContents(event.sender);
  return window ? chooseProject(window) : undefined;
});

async function chooseDirectory(
  window: BrowserWindow,
  opts?: { title?: string; defaultPath?: string }
): Promise<string | undefined> {
  const dialogOpts: Electron.OpenDialogOptions = {
    title: opts?.title || "选择目录",
    buttonLabel: "选择",
    properties: ["openDirectory", "createDirectory"]
  };
  if (opts?.defaultPath) dialogOpts.defaultPath = opts.defaultPath;
  const result = await dialog.showOpenDialog(window, dialogOpts);
  return result.canceled ? undefined : result.filePaths[0];
}

ipcMain.handle("tapmakerwork:choose-directory", async (event, opts?: { title?: string; defaultPath?: string }) => {
  const window = BrowserWindow.fromWebContents(event.sender);
  return window ? chooseDirectory(window, opts) : undefined;
});

ipcMain.handle("tapmakerwork:preview-mount", async (_event, opts: {
  url: string;
  x: number;
  y: number;
  width: number;
  height: number;
  orientation?: string;
}) => {
  const ensured = ensurePreviewView();
  if ("error" in ensured) return { ok: false, error: ensured.error };
  const { view } = ensured;
  if (!opts?.url) return { ok: false, error: "preview_url_required" };
  if (!isWebUrl(opts.url)) return { ok: false, error: "preview_url_must_be_http" };
  const width = Math.max(120, Math.round(opts.width));
  const height = Math.max(160, Math.round(opts.height));
  view.setBounds({ x: Math.round(opts.x), y: Math.round(opts.y), width, height });
  try {
    const current = view.webContents.getURL();
    if (current !== opts.url) await view.webContents.loadURL(opts.url);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
  view.setVisible(true);
  return { ok: true };
});

ipcMain.handle("tapmakerwork:preview-reload", async () => {
  if (!previewView) return { ok: false };
  previewView.webContents.reload();
  return { ok: true };
});

ipcMain.handle("tapmakerwork:preview-unmount", async () => {
  if (previewView) previewView.setVisible(false);
  return { ok: true };
});

function makerConsolePartition(accountId: string): string {
  const safe = accountId.replace(/[^a-zA-Z0-9_-]/g, "_") || "default";
  // 制造后台与开发者后台共用分区，同一账号 Cookie 互通；不同账号必须不同 partition。
  // 使用 console-v2 前缀，避免早期误复用视图时污染过的旧分区。
  return `persist:tapmakerwork-console-v2-${safe}`;
}

function detachMakerConsoleView(): void {
  if (!makerConsoleView || makerConsoleView.webContents.isDestroyed()) return;
  try {
    mainWindow?.contentView.removeChildView(makerConsoleView);
  } catch {
    // already detached
  }
  if (makerConsoleWindow && !makerConsoleWindow.isDestroyed()) {
    try {
      makerConsoleWindow.contentView.removeChildView(makerConsoleView);
    } catch {
      // ignore
    }
  }
}

function destroyMakerConsoleView(): void {
  detachMakerConsoleView();
  if (makerConsoleView && !makerConsoleView.webContents.isDestroyed()) {
    try {
      makerConsoleView.webContents.close();
    } catch {
      // ignore
    }
  }
  makerConsoleView = null;
  makerConsoleViewPartition = "";
}

async function navigateConsole(view: WebContentsView, site: TapConsoleSite): Promise<void> {
  const target = consoleUrlForSite(site);
  makerConsoleSite = site;
  try {
    const current = view.webContents.getURL();
    if (current.startsWith(target.replace(/\/$/, ""))) return;
  } catch {
    // ignore
  }
  await view.webContents.loadURL(target);
  if (makerConsoleWindow && !makerConsoleWindow.isDestroyed()) {
    makerConsoleWindow.setTitle(site === "developer" ? "开发者后台 · TapMakerWork" : "制造后台 · TapMakerWork");
  }
}

async function ensureMakerConsoleView(accountId: string, site: TapConsoleSite = makerConsoleSite, force = false): Promise<{ view: WebContentsView } | { error: string }> {
  const id = accountId || "default";
  const partition = makerConsolePartition(id);
  const reusable = !force
    && makerConsoleView
    && !makerConsoleView.webContents.isDestroyed()
    && makerConsoleViewPartition === partition;
  if (reusable) {
    makerConsoleAccountId = id;
    try {
      await navigateConsole(makerConsoleView!, site);
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
    return { view: makerConsoleView! };
  }

  destroyMakerConsoleView();
  const consoleSession = session.fromPartition(partition, { cache: true });
  makerConsoleView = new WebContentsView({
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      session: consoleSession
    }
  });
  makerConsoleViewPartition = partition;
  makerConsoleAccountId = id;
  makerConsoleSite = site;
  makerConsoleView.webContents.setWindowOpenHandler(({ url }) => {
    if (isHttpsUrl(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  try {
    await makerConsoleView.webContents.loadURL(consoleUrlForSite(site));
  } catch (error) {
    destroyMakerConsoleView();
    return { error: error instanceof Error ? error.message : String(error) };
  }
  return { view: makerConsoleView };
}

async function readMakerWebLogin(accountId: string): Promise<{ loggedIn: boolean }> {
  try {
    const ses = session.fromPartition(makerConsolePartition(accountId || "default"), { cache: true });
    const byMaker = await ses.cookies.get({ url: MAKER_CONSOLE_URL });
    const byDeveloper = await ses.cookies.get({ url: DEVELOPER_CONSOLE_URL });
    const byDomain = await ses.cookies.get({ domain: ".taptap.cn" });
    const cookies = [...byMaker, ...byDeveloper, ...byDomain];
    const loggedIn = cookies.some((cookie) => cookie.value && /session|token|auth|login|user|ssid|acw|jwt/i.test(cookie.name));
    return { loggedIn };
  } catch {
    return { loggedIn: false };
  }
}

function notifyMakerConsoleMode(): void {
  mainWindow?.webContents.send("tapmakerwork:maker-console-mode", {
    mode: makerConsoleMode,
    accountId: makerConsoleAccountId,
    site: makerConsoleSite,
    partition: makerConsoleViewPartition
  });
}

ipcMain.handle("tapmakerwork:maker-console-mount", async (_event, opts: {
  accountId?: string;
  site?: TapConsoleSite;
  x: number;
  y: number;
  width: number;
  height: number;
}) => {
  const site = normalizeConsoleSite(opts?.site ?? makerConsoleSite);
  const accountId = opts?.accountId || makerConsoleAccountId || "default";
  if (makerConsoleMode === "popout" && makerConsoleWindow && !makerConsoleWindow.isDestroyed()) {
    const ensured = await ensureMakerConsoleView(accountId, site);
    if ("error" in ensured) return { ok: false, error: ensured.error };
    return { ok: true, mode: "popout" as const, accountId: makerConsoleAccountId, site: makerConsoleSite, partition: makerConsoleViewPartition };
  }
  const window = mainWindow && !mainWindow.isDestroyed() ? mainWindow : BrowserWindow.getAllWindows()[0];
  if (!window) return { ok: false, error: "window_unavailable" };
  const ensured = await ensureMakerConsoleView(accountId, site);
  if ("error" in ensured) return { ok: false, error: ensured.error };
  const { view } = ensured;
  detachMakerConsoleView();
  window.contentView.addChildView(view);
  const width = Math.max(320, Math.round(opts.width));
  const height = Math.max(240, Math.round(opts.height));
  view.setBounds({ x: Math.round(opts.x), y: Math.round(opts.y), width, height });
  view.setVisible(true);
  makerConsoleMode = "embedded";
  notifyMakerConsoleMode();
  return { ok: true, mode: "embedded" as const, accountId: makerConsoleAccountId, site: makerConsoleSite, partition: makerConsoleViewPartition };
});

ipcMain.handle("tapmakerwork:maker-console-unmount", async () => {
  if (makerConsoleMode === "popout") return { ok: true, mode: makerConsoleMode, site: makerConsoleSite };
  // 关闭面板时销毁视图，避免下次误复用旧 partition
  destroyMakerConsoleView();
  makerConsoleMode = "hidden";
  notifyMakerConsoleMode();
  return { ok: true, mode: "hidden" as const, site: makerConsoleSite };
});

ipcMain.handle("tapmakerwork:maker-console-reload", async () => {
  if (!makerConsoleView || makerConsoleView.webContents.isDestroyed()) return { ok: false, error: "console_not_open" };
  makerConsoleView.webContents.reload();
  return { ok: true };
});

ipcMain.handle("tapmakerwork:maker-console-set-site", async (_event, siteRaw: unknown) => {
  const site = normalizeConsoleSite(siteRaw);
  if (!makerConsoleView || makerConsoleView.webContents.isDestroyed()) {
    makerConsoleSite = site;
    return { ok: true, site, mode: makerConsoleMode };
  }
  try {
    await navigateConsole(makerConsoleView, site);
    notifyMakerConsoleMode();
    return { ok: true, site: makerConsoleSite, mode: makerConsoleMode };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
});

ipcMain.handle("tapmakerwork:maker-console-set-account", async (_event, accountId: string, siteRaw?: unknown) => {
  const id = typeof accountId === "string" && accountId ? accountId : "default";
  const site = siteRaw === undefined ? makerConsoleSite : normalizeConsoleSite(siteRaw);
  const targetPartition = makerConsolePartition(id);

  // 隐藏态也要丢掉错误 partition 的残留视图，否则下次 mount 会复用旧 Cookie
  if (makerConsoleMode === "hidden") {
    if (makerConsoleView && makerConsoleViewPartition !== targetPartition) {
      destroyMakerConsoleView();
    }
    makerConsoleAccountId = id;
    makerConsoleSite = site;
    return { ok: true, accountId: id, mode: makerConsoleMode, site, partition: makerConsoleViewPartition || targetPartition };
  }

  const previousMode = makerConsoleMode;
  const ensured = await ensureMakerConsoleView(id, site, true);
  if ("error" in ensured) return { ok: false, error: ensured.error };
  if (previousMode === "popout" && makerConsoleWindow && !makerConsoleWindow.isDestroyed()) {
    detachMakerConsoleView();
    makerConsoleWindow.contentView.addChildView(ensured.view);
    const bounds = makerConsoleWindow.getContentBounds();
    ensured.view.setBounds({ x: 0, y: 0, width: bounds.width, height: bounds.height });
    ensured.view.setVisible(true);
    makerConsoleMode = "popout";
  } else if (mainWindow && !mainWindow.isDestroyed()) {
    detachMakerConsoleView();
    mainWindow.contentView.addChildView(ensured.view);
    ensured.view.setVisible(true);
    makerConsoleMode = "embedded";
  }
  notifyMakerConsoleMode();
  return { ok: true, accountId: makerConsoleAccountId, mode: makerConsoleMode, site: makerConsoleSite, partition: makerConsoleViewPartition };
});

ipcMain.handle("tapmakerwork:maker-console-pop-out", async (_event, opts?: { accountId?: string; site?: TapConsoleSite }) => {
  const site = normalizeConsoleSite(opts?.site ?? makerConsoleSite);
  const ensured = await ensureMakerConsoleView(opts?.accountId || makerConsoleAccountId || "default", site);
  if ("error" in ensured) return { ok: false, error: ensured.error };
  const { view } = ensured;
  if (makerConsoleWindow && !makerConsoleWindow.isDestroyed()) {
    makerConsoleWindow.focus();
    makerConsoleMode = "popout";
    notifyMakerConsoleMode();
    return { ok: true, mode: "popout" as const, site: makerConsoleSite };
  }
  detachMakerConsoleView();
  const pop = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 720,
    minHeight: 480,
    backgroundColor: "#0d1017",
    title: site === "developer" ? "开发者后台 · TapMakerWork" : "制造后台 · TapMakerWork",
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  makerConsoleWindow = pop;
  pop.contentView.addChildView(view);
  const bounds = pop.getContentBounds();
  view.setBounds({ x: 0, y: 0, width: bounds.width, height: bounds.height });
  view.setVisible(true);
  pop.on("resize", () => {
    if (!makerConsoleView || makerConsoleView.webContents.isDestroyed() || !makerConsoleWindow) return;
    const next = makerConsoleWindow.getContentBounds();
    makerConsoleView.setBounds({ x: 0, y: 0, width: next.width, height: next.height });
  });
  pop.on("closed", () => {
    makerConsoleWindow = null;
    if (makerConsoleMode === "popout") {
      destroyMakerConsoleView();
      makerConsoleMode = "hidden";
      notifyMakerConsoleMode();
      mainWindow?.webContents.send("tapmakerwork:maker-console-popout-closed");
    }
  });
  makerConsoleMode = "popout";
  notifyMakerConsoleMode();
  return { ok: true, mode: "popout" as const, site: makerConsoleSite };
});

ipcMain.handle("tapmakerwork:maker-console-pop-in", async (_event, opts: {
  accountId?: string;
  site?: TapConsoleSite;
  x: number;
  y: number;
  width: number;
  height: number;
}) => {
  const site = normalizeConsoleSite(opts?.site ?? makerConsoleSite);
  if (makerConsoleWindow && !makerConsoleWindow.isDestroyed()) {
    makerConsoleMode = "embedded";
    makerConsoleWindow.close();
    makerConsoleWindow = null;
  }
  const window = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
  if (!window) return { ok: false, error: "window_unavailable" };
  const ensured = await ensureMakerConsoleView(opts?.accountId || makerConsoleAccountId || "default", site);
  if ("error" in ensured) return { ok: false, error: ensured.error };
  detachMakerConsoleView();
  window.contentView.addChildView(ensured.view);
  const width = Math.max(320, Math.round(opts.width));
  const height = Math.max(240, Math.round(opts.height));
  ensured.view.setBounds({ x: Math.round(opts.x), y: Math.round(opts.y), width, height });
  ensured.view.setVisible(true);
  makerConsoleMode = "embedded";
  notifyMakerConsoleMode();
  return { ok: true, mode: "embedded" as const, site: makerConsoleSite };
});

ipcMain.handle("tapmakerwork:maker-console-web-login", async (_event, accountId?: string) => {
  return readMakerWebLogin(accountId || makerConsoleAccountId || "default");
});

ipcMain.handle("tapmakerwork:maker-console-open-external", async (_event, siteRaw?: unknown) => {
  const site = normalizeConsoleSite(siteRaw ?? makerConsoleSite);
  await shell.openExternal(consoleUrlForSite(site));
  return { ok: true, site };
});

ipcMain.handle("tapmakerwork:preview-capture", async () => {
  if (!previewView || previewView.webContents.isDestroyed()) return { ok: false, error: "preview_not_mounted" };
  try {
    const image = await previewView.webContents.capturePage();
    return { ok: true, dataUrl: image.toDataURL() };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
});

ipcMain.handle("tapmakerwork:runtime-capture", async (_event, opts?: RuntimeCaptureOptions) => {
  if (process.platform === "win32") return captureOnWindows(opts);
  const permission = process.platform === "darwin" ? systemPreferences.getMediaAccessStatus("screen") : "granted";
  // macOS 的录屏授权无法在应用内申请（askForMediaAccess 只支持麦克风与摄像头），
  // 而 getSources() 一旦在未授权时被调用就会顶出系统 TCC 授权框。渲染层有三个
  // 后台轮询在抓屏，放行会让系统框反复出现，因此默认拦住：只有显式请求才枚举窗口。
  if (permission !== "granted" && !(permission === "not-determined" && opts?.allowPermissionPrompt)) {
    return {
      ok: false,
      error: "screen_recording_permission_required",
      permission,
      candidates: []
    };
  }
  try {
    const viewportAspect = runtimeViewportAspect(opts);
    const targetAspect = viewportAspect ?? (opts?.orientation === "landscape" ? 16 / 9 : 9 / 16);
    const thumbnailSize = viewportAspect == null ? { width: 1280, height: 1280 }
      : targetAspect > 1 ? { width: 1280, height: 720 } : { width: 720, height: 1280 };
    const sources = await desktopCapturer.getSources({
      types: ["window"],
      thumbnailSize,
      fetchWindowIcons: false
    });
    const eligibleSources = sources.filter((source) => !/^TapMakerWork$/i.test(source.name));
    const candidates = eligibleSources
      .map((source) => ({ id: source.id, name: source.name }));
    const rankedSources = eligibleSources.map((source) => {
      const size = source.thumbnail.getSize();
      return {
        source,
        name: source.name,
        width: size.width,
        height: size.height
      };
    });
    const selectedRanked = opts?.sourceId
      ? rankedSources.find((item) => item.source.id === opts.sourceId)
      : selectRuntimeWindow(rankedSources, [opts?.projectName || "", opts?.projectTitle || ""], { targetAspect });
    const selected = selectedRanked?.source;
    // A bare project-name window is commonly the editor (Cursor/VS Code). Do
    // not present it as the game's final frame unless the user picks it.
    if (!selected) {
      return {
        ok: false,
        error: "runtime_window_not_found",
        permission,
        candidates
      };
    }
    if (selected.thumbnail.isEmpty()) {
      return {
        ok: false,
        error: permission === "granted" ? "runtime_frame_empty" : "screen_recording_permission_required",
        permission,
        candidates
      };
    }
    // Runtime window captures include native title chrome on macOS. Crop the largest
    // viewport-shaped rect, anchored to the bottom so the title bar is removed first.
    const frame = viewportAspect == null ? selected.thumbnail : cropRuntimeFrame(selected.thumbnail, viewportAspect);
    const frameSize = frame.getSize();
    const encoded = runtimeFrameEncoder.encode(`${selected.id}:${frameSize.width}x${frameSize.height}`, frame, opts?.knownFrameId);
    return {
      ok: true,
      sourceId: selected.id,
      sourceName: selected.name,
      ...encoded,
      width: frameSize.width,
      height: frameSize.height,
      permission,
      candidates
    };
  } catch (error) {
    return {
      ok: false,
      error: permission === "granted"
        ? error instanceof Error ? error.message : String(error)
        : "screen_recording_permission_required",
      permission,
      candidates: []
    };
  }
});

ipcMain.handle("tapmakerwork:runtime-interact", async (_event, opts?: {
  sourceName?: string;
  sourceId?: string;
  normalizedX?: number;
  normalizedY?: number;
  viewportWidth?: number;
  viewportHeight?: number;
}) => {
  if (process.platform === "win32") return interactOnWindows(opts);
  if (process.platform !== "darwin") return { ok: false, error: "runtime_input_platform_unsupported" };
  const sourceName = opts?.sourceName?.trim() || "";
  const sourceId = opts?.sourceId?.trim() || "";
  const viewportWidth = Number(opts?.viewportWidth || 0);
  const viewportHeight = Number(opts?.viewportHeight || 0);
  if (!sourceName || !sourceId || viewportWidth <= 0 || viewportHeight <= 0) return { ok: false, error: "runtime_input_target_required" };
  try {
    const bounds = await resolveRuntimeWindowBounds(sourceId);
    if (!bounds) return { ok: false, error: "runtime_input_window_not_found" };
    const point = runtimeViewportPoint(
      bounds,
      viewportWidth / viewportHeight,
      Number(opts?.normalizedX || 0),
      Number(opts?.normalizedY || 0)
    );
    // Runtime engines ignore background mouse events. Briefly make the native
    // game key, send a real click, then restore the editor immediately.
    // Activate by PID: `open -a` with the bundle's inner executable can spawn a second instance.
    await execFileAsync("/usr/bin/osascript", ["-l", "JavaScript", "-e", runtimeActivateScript, String(bounds.pid)], { timeout: 2_000 });
    await execFileAsync("/usr/bin/osascript", [
      "-l", "JavaScript", "-e", runtimeMouseEventScript,
      String(point.x), String(point.y)
    ], { timeout: 2_000 });
    app.focus({ steal: true });
    mainWindow?.show();
    mainWindow?.focus();
    return { ok: true };
  } catch (error) {
    app.focus({ steal: true });
    mainWindow?.show();
    mainWindow?.focus();
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
});

interface ReportedMakerAccount {
  id: string;
  label: string;
  global: boolean;
}

let reportedAccounts: ReportedMakerAccount[] = [];

function installApplicationMenu(): void {
  const accountItems: Electron.MenuItemConstructorOptions[] = reportedAccounts.length
    ? reportedAccounts.map((account) => ({
      label: account.label,
      type: "radio",
      checked: account.global,
      click: () => {
        if (account.global) return;
        mainWindow?.webContents.send("tapmakerwork:switch-global-account", account.id);
      }
    }))
    : [{ label: "正在读取账号…", enabled: false }];
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {
      label: app.name,
      submenu: [
        { role: "about" },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "unhide" },
        { type: "separator" },
        { role: "quit" }
      ]
    },
    {
      label: "文件",
      submenu: [
        {
          label: "打开项目…",
          accelerator: "CmdOrCtrl+O",
          click: async () => {
            const window = BrowserWindow.getFocusedWindow();
            if (!window) return;
            const projectPath = await chooseProject(window);
            if (projectPath) window.webContents.send("tapmakerwork:open-project", projectPath);
          }
        },
        {
          label: "关闭当前项目",
          click: () => BrowserWindow.getFocusedWindow()?.webContents.send("tapmakerwork:close-project")
        }
      ]
    },
    {
      label: "编辑",
      submenu: [
        {
          label: "撤销",
          accelerator: "CmdOrCtrl+Z",
          registerAccelerator: false,
          click: () => BrowserWindow.getFocusedWindow()?.webContents.send("tapmakerwork:history-action", "undo")
        },
        {
          label: "重做",
          accelerator: process.platform === "darwin" ? "CmdOrCtrl+Shift+Z" : "CmdOrCtrl+Y",
          registerAccelerator: false,
          click: () => BrowserWindow.getFocusedWindow()?.webContents.send("tapmakerwork:history-action", "redo")
        },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" }
      ]
    },
    {
      label: "账号",
      submenu: [
        ...accountItems,
        { type: "separator" },
        {
          label: "管理账号…",
          click: () => mainWindow?.webContents.send("tapmakerwork:manage-accounts")
        }
      ]
    },
    { label: "窗口", submenu: [{ role: "minimize" }, { role: "zoom" }, { role: "front" }] },
    {
      label: "帮助",
      submenu: [
        {
          label: "检查更新…",
          accelerator: "CmdOrCtrl+Shift+U",
          click: () => {
            void checkForDesktopUpdates(false).then((state) => {
              mainWindow?.webContents.send("tapmakerwork:update-prompt", state);
            });
          }
        },
        {
          label: "打开官网",
          click: () => {
            void shell.openExternal(safeExternalUrl(updateState.siteUrl, "https://androidsix.github.io/tapmakerwork-site/"));
          }
        },
        {
          label: "打开发行版页面",
          click: () => {
            void shell.openExternal(safeExternalUrl(updateState.releaseUrl, GITEE_RELEASES_URL));
          }
        }
      ]
    }
  ]));
}

ipcMain.on("tapmakerwork:accounts-report", (_event, value: unknown) => {
  if (!Array.isArray(value)) return;
  reportedAccounts = value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const row = item as Partial<ReportedMakerAccount>;
    if (typeof row.id !== "string" || row.id === "" || typeof row.label !== "string" || row.label === "") return [];
    return [{ id: row.id, label: row.label, global: Boolean(row.global) }];
  });
  if (app.isReady()) installApplicationMenu();
});

const idlePreviewPolicy = new PreviewIdlePolicy();
let idlePreviewEnabled = readDesktopSettings().idlePreviewStop !== false;
let idlePreviewCheckRunning = false;
let idlePreviewGeneration = 0;
let idlePreviewTimer: ReturnType<typeof setInterval> | undefined;
const localBridge = "http://127.0.0.1:43121";

function resetIdlePreview(): void {
  idlePreviewGeneration++;
  idlePreviewPolicy.reset();
}

function canCheckIdlePreview(): boolean {
  return idlePreviewEnabled && !appQuitting && !BrowserWindow.getFocusedWindow() && powerMonitor.getSystemIdleTime() >= PREVIEW_IDLE_SECONDS;
}

async function foregroundProcessId(): Promise<number> {
  if (process.platform === "win32") return windowsBridge().foregroundPid();
  if (process.platform !== "darwin") return 0;
  const { stdout } = await execFileAsync("/usr/bin/osascript", ["-l", "JavaScript", "-e",
    "ObjC.import('AppKit'); Number($.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier)"], { timeout: 2_000 });
  return Number(stdout.trim()) || 0;
}

function previewIdleNotice(body: string): Promise<boolean> {
  if (!Notification.isSupported()) return Promise.resolve(false);
  return new Promise((resolve) => {
    const notice = new Notification({ title: "TapMakerWork 本地预览", body, silent: true });
    const timer = setTimeout(() => finish(false), 3_000);
    const finish = (shown: boolean) => {
      clearTimeout(timer);
      notice.removeAllListeners();
      resolve(shown);
    };
    notice.once("show", () => finish(true));
    notice.once("failed", () => finish(false));
    notice.show();
  });
}

async function checkIdlePreview(): Promise<void> {
  if (idlePreviewCheckRunning) return;
  if (!canCheckIdlePreview()) { resetIdlePreview(); return; }
  idlePreviewCheckRunning = true;
  const generation = idlePreviewGeneration;
  try {
    const res = await fetch(`${localBridge}/api/maker/preview/idle-sessions`, { signal: AbortSignal.timeout(3_000) });
    if (!res.ok) { resetIdlePreview(); return; }
    const { sessions } = await res.json() as { sessions: IdlePreview[] };
    const foregroundPid = sessions.length ? await foregroundProcessId() : 0;
    if (generation !== idlePreviewGeneration || !canCheckIdlePreview()) { resetIdlePreview(); return; }
    const { warn, stop } = idlePreviewPolicy.decide(sessions, foregroundPid, Date.now());
    for (const item of warn) {
      if (generation !== idlePreviewGeneration || !canCheckIdlePreview()) { resetIdlePreview(); return; }
      const shown = await previewIdleNotice(`「${path.basename(item.projectRoot)}」的本地预览将在 2 分钟后自动停止。操作键鼠即可保留。`);
      if (generation !== idlePreviewGeneration || !canCheckIdlePreview()) { resetIdlePreview(); return; }
      if (shown) idlePreviewPolicy.warningShown(item, Date.now());
    }
    for (const item of stop) {
      const currentForeground = await foregroundProcessId();
      if (generation !== idlePreviewGeneration || !canCheckIdlePreview()) { resetIdlePreview(); return; }
      if (!currentForeground || currentForeground === item.runtimePid) { resetIdlePreview(); continue; }
      const stopped = await fetch(`${localBridge}/api/maker/preview/stop`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ projectRoot: item.projectRoot, idleSession: item }),
        signal: AbortSignal.timeout(65_000)
      });
      if (stopped.ok) void previewIdleNotice(`「${path.basename(item.projectRoot)}」的本地预览已停止。需要时可重新启动。`);
    }
  } catch {
    // If idle or session verification fails, prefer leaving the preview alone.
    resetIdlePreview();
  } finally {
    idlePreviewCheckRunning = false;
  }
}

ipcMain.handle("tapmakerwork:preview-idle-get", () => idlePreviewEnabled);
ipcMain.handle("tapmakerwork:preview-idle-set", (event, enabled: unknown) => {
  if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame || typeof enabled !== "boolean") return idlePreviewEnabled;
  writeDesktopSettings({ idlePreviewStop: enabled });
  idlePreviewEnabled = enabled;
  resetIdlePreview();
  return idlePreviewEnabled;
});

app.whenReady().then(async () => {
  desktopLog("app ready");
  installUpdaterEvents();
  try {
    configureUpdater();
  } catch (error) {
    updateConfigured = false;
    sendUpdateState({ phase: "error", message: updateErrorMessage(error) });
  }
  try {
    desktopLog("starting packaged bridge");
    await startPackagedBridge();
    desktopLog("packaged bridge ready");
  } catch (error) {
    desktopLog(`packaged bridge failed: ${error instanceof Error ? error.stack || error.message : String(error)}`);
    dialog.showErrorBox("TapMakerWork Bridge 启动失败", error instanceof Error ? error.message : String(error));
  }
  desktopLog("creating main window");
  createWindow();
  if (app.isPackaged && (process.platform === "darwin" || process.platform === "win32")) {
    idlePreviewTimer = setInterval(() => void checkIdlePreview(), 30_000);
    powerMonitor.on("suspend", resetIdlePreview);
    powerMonitor.on("resume", resetIdlePreview);
  }
  ensureTelemetry().start();
  sendPermissionState();
  app.on("browser-window-focus", (_event, window) => {
    resetIdlePreview();
    if (window === mainWindow) sendPermissionState();
  });
  if (app.isPackaged && updateConfigured) {
    setTimeout(() => {
      void checkForDesktopUpdates(true);
      mainWindow?.webContents.send("tapmakerwork:telemetry-track", "update.check", { silent: true });
    }, 8_000);
    startUpdateCheckTimer();
  } else if (updateConfigured) {
    setTimeout(() => {
      void checkForDesktopUpdates(true);
    }, 12_000);
  }
  installApplicationMenu();
  app.on("activate", () => {
    if (!mainWindow) {
      createWindow();
      if (app.isPackaged && updateConfigured) startUpdateCheckTimer();
    }
  });
}).catch((error) => {
  desktopLog(`startup failed: ${error instanceof Error ? error.stack || error.message : String(error)}`);
  dialog.showErrorBox("TapMakerWork 启动失败", error instanceof Error ? error.message : String(error));
});

app.on("window-all-closed", () => {
  stopUpdateCheckTimer();
  destroyPreviewView();
  mainWindow = null;
  if (process.platform !== "darwin") app.quit();
});

app.on("before-quit", () => {
  appQuitting = true;
  if (idlePreviewTimer) clearInterval(idlePreviewTimer);
  resetIdlePreview();
  try {
    telemetry?.stop();
  } catch {
    // never block quit on telemetry
  }
  stopPackagedBridge();
  windowsRuntime?.close();
  windowsRuntime = undefined;
});
