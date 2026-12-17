/**
 * Track to Something desktop: Electron shell around the web app built locally (no server).
 * Serves apps/web/dist through a privileged app:// scheme with COOP/COEP (SharedArrayBuffer),
 * grants mic / MIDI / system-audio loopback, and exposes the native outputs over IPC.
 */
import { BrowserWindow, app, desktopCapturer, ipcMain, net, protocol, session, shell } from "electron";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Outputs } from "./outputs";
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { showSplash } = require("@popuri/kit/electron/splash") as { showSplash(o: { appName: string; fontPath?: string; icon?: string }): { handOver(w: BrowserWindow): void; close?(): void } };

const APP_NAME = "Track to Something";
const SCHEME = "app";

protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true } }]);

function webRoot(): string {
  const candidates = [path.join(__dirname, "..", "web-dist"), path.join(__dirname, "..", "..", "web", "dist")];
  const root = candidates.find((c) => fs.existsSync(path.join(c, "index.html")));
  if (!root) throw new Error("Web build not found: run `npm run build:web` first.");
  return root;
}

const MIME: Record<string, string> = { ".js": "text/javascript", ".css": "text/css", ".html": "text/html", ".ttf": "font/ttf", ".png": "image/png", ".svg": "image/svg+xml", ".json": "application/json", ".wav": "audio/wav", ".ico": "image/x-icon" };

function serveWeb(): void {
  const root = webRoot();
  protocol.handle(SCHEME, async (req) => {
    const url = new URL(req.url);
    const rel = decodeURIComponent(url.pathname).replace(/^\/+/, "") || "index.html";
    const file = path.normalize(path.join(root, rel));
    if (!file.startsWith(root)) return new Response("Forbidden", { status: 403 });
    const res = await net.fetch(pathToFileURL(fs.existsSync(file) ? file : path.join(root, "index.html")).toString());
    const headers = new Headers(res.headers);
    headers.set("Content-Type", MIME[path.extname(file)] ?? headers.get("Content-Type") ?? "application/octet-stream");
    headers.set("Cross-Origin-Opener-Policy", "same-origin");
    headers.set("Cross-Origin-Embedder-Policy", "require-corp");
    headers.set("Cross-Origin-Resource-Policy", "same-origin");
    return new Response(res.body, { status: res.status, headers });
  });
}

function grantPermissions(): void {
  const ses = session.defaultSession;
  const allowed = new Set(["media", "midi", "fullscreen", "clipboard-sanitized-write"]);
  ses.setPermissionRequestHandler((_wc, permission, cb) => cb(allowed.has(permission)));
  ses.setPermissionCheckHandler((_wc, permission) => allowed.has(permission));
  // "System audio": capture what the computer plays (Windows loopback; macOS needs a virtual device).
  ses.setDisplayMediaRequestHandler(async (_req, cb) => {
    const sources = await desktopCapturer.getSources({ types: ["screen"] });
    cb({ video: sources[0], audio: process.platform === "win32" ? "loopback" : undefined });
  });
}

let outputs: Outputs;

function registerIpc(win: BrowserWindow): void {
  ipcMain.handle("outputs:status", () => outputs.status());
  ipcMain.handle("outputs:startStream", (_e, o) => outputs.startStream(o));
  ipcMain.handle("outputs:stopStream", () => outputs.stopStream());
  ipcMain.handle("outputs:startDdp", (_e, o) => outputs.startDdp(o));
  ipcMain.handle("outputs:stopDdp", () => outputs.stopDdp());
  ipcMain.handle("outputs:startSpout", () => outputs.startSpout());
  ipcMain.handle("outputs:stopSpout", () => outputs.stopSpout());
  ipcMain.on("outputs:video", (_e, data: Uint8Array) => outputs.writeVideo(data));
  ipcMain.on("outputs:audio", (_e, data: Uint8Array) => outputs.writeAudio(data));
  ipcMain.on("outputs:ddp", (_e, data: Uint8Array) => outputs.sendDdp(data));
  ipcMain.on("open-external", (_e, url: string) => {
    if (/^https:\/\//.test(url)) void shell.openExternal(url);
  });
  win.on("closed", () => outputs.dispose());
}

async function createWindow(): Promise<void> {
  // The kit's font cannot be found from the bundled main process: ship it as a resource.
  const fontPath = app.isPackaged ? path.join(process.resourcesPath, "fonts/Staatliches-Regular.ttf") : path.resolve(app.getAppPath(), "../../../popuri-kit/fonts/Staatliches-Regular.ttf");
  const icon = path.join(app.getAppPath(), "build", "icon.png");
  const splash = showSplash({ appName: APP_NAME, fontPath, icon });
  const win = new BrowserWindow({
    icon,
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    show: false,
    backgroundColor: "#111111",
    title: APP_NAME,
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, "preload.cjs"), contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false },
  });
  registerIpc(win);
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  win.once("ready-to-show", () => splash.handOver(win));
  await win.loadURL(`${SCHEME}://bundle/index.html`);
  if (process.env.TTS_DEVTOOLS) win.webContents.openDevTools({ mode: "detach" });
}

// Hardware video decode/encode for WebCodecs, and no throttling of the render loop when hidden.
app.commandLine.appendSwitch("enable-features", "SharedArrayBuffer");
app.commandLine.appendSwitch("disable-renderer-backgrounding");

app.whenReady().then(async () => {
  outputs = new Outputs(process.resourcesPath ?? __dirname);
  serveWeb();
  grantPermissions();
  await createWindow();
});

app.on("window-all-closed", () => app.quit());
