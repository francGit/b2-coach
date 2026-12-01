import { app, BrowserWindow, dialog, ipcMain, Notification, session, shell } from "electron";
import { copyFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// claves: ~/Library/Application Support/B2 Coach/.env (se crea desde la plantilla la primera vez)
const envFile = path.join(app.getPath("userData"), ".env");
function loadEnv() {
  if (!existsSync(envFile)) copyFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../.env.example"), envFile);
  process.loadEnvFile(envFile);
  // con Claude Code o Antigravity (Gemini) instalados no hace falta clave: se usa tu cuenta (Ajustes → Conexión con tu cuenta)
  const cli = ["claude", "agy"].some((n) => [path.join(app.getPath("home"), ".local/bin", n), `/opt/homebrew/bin/${n}`, `/usr/local/bin/${n}`].some(existsSync));
  return cli || Boolean(process.env.GEMINI_API_KEY || process.env.ANTHROPIC_API_KEY);
}

app.whenReady().then(async () => {
  // icono en el Dock también al abrirla desde el código (la app empaquetada ya lo trae)
  if (process.platform === "darwin" && !app.isPackaged) app.dock?.setIcon(path.join(path.dirname(fileURLToPath(import.meta.url)), "../build/icon.png"));
  // micrófono para el dictado; nada más
  session.defaultSession.setPermissionRequestHandler((_wc, perm, cb) => cb(perm === "media"));
  session.defaultSession.setPermissionCheckHandler((_wc, perm) => perm === "media");

  if (!loadEnv()) {
    const { response } = await dialog.showMessageBox({
      type: "info", buttons: ["Abrir .env", "Seguir sin clave"], defaultId: 0,
      message: "Falta tu clave de API",
      detail: `Pon GEMINI_API_KEY en\n${envFile}\ny vuelve a abrir B2 Coach.`,
    });
    if (response === 0) { shell.openPath(envFile); return app.quit(); }
  }

  let port, server;
  try {
    process.env.B2_DATA = app.getPath("userData");
    process.env.DEVCOACH_DATA = path.join(app.getPath("appData"), "Dev Coach");
    server = await import("../server.mjs");
    port = await server.ready;
  } catch (e) {
    dialog.showErrorBox("B2 Coach", e.code === "EADDRINUSE"
      ? "El puerto ya está en uso. Cierra la otra copia de B2 Coach o cambia PORT en .env."
      : e.message);
    return app.quit();
  }

  let win;
  const open = (hash = "") => {
    if (win && !win.isDestroyed()) { if (hash) win.loadURL(`http://localhost:${port}/#${hash}`); return win.show(); }
    win = new BrowserWindow({ width: 1100, height: 820, title: "B2 Coach", backgroundColor: "#f7f7f4",
      webPreferences: { preload: path.join(path.dirname(fileURLToPath(import.meta.url)), "preload.cjs") } });
    win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: "deny" }; });
    win.loadURL(`http://localhost:${port}/#${hash}`);
  };
  app.on("activate", () => open());
  // elegir la carpeta de la copia en la nube (Google Drive, iCloud…): solo la que el usuario señala
  ipcMain.handle("pick-folder", async () => {
    const cloud = path.join(app.getPath("home"), "Library", "CloudStorage");
    const r = await dialog.showOpenDialog(win, { title: "Carpeta para la copia de B2 Coach", buttonLabel: "Usar esta carpeta",
      properties: ["openDirectory", "createDirectory"], defaultPath: existsSync(cloud) ? cloud : app.getPath("home") });
    return r.canceled ? null : r.filePaths[0];
  });
  // antes de salir, se escribe la copia en la nube que estuviera pendiente
  let flushed = false;
  app.on("before-quit", (e) => {
    if (flushed) return;
    e.preventDefault(); flushed = true;
    Promise.allSettled([server.flushCloud(), server.stopTTS()]).finally(() => app.quit());
  });
  // abierta al iniciar sesión solo para el recordatorio: sin ventana
  if (!app.getLoginItemSettings().wasOpenedAsHidden) open();

  // ---------- recordatorio diario ----------
  // la configuración vive en el progreso (SQLite): reminder = { on, time: "HH:MM", atLogin }
  const { DAILY } = await import("../public/plan.js");
  const { weekSummary, summaryText } = await import("../public/summary.js");
  const weekly = new Map(); // perfil → domingo ya resumido
  const notified = new Map(); let loginItem; // perfil → día ya avisado
  const check = () => {
    const all = server.allStates();
    const atLogin = all.some(({ state: r }) => r.reminder?.on && r.reminder.atLogin);
    if (app.isPackaged && atLogin !== loginItem) { app.setLoginItemSettings({ openAtLogin: atLogin, openAsHidden: true }); loginItem = atLogin; }
    const now = new Date(), hhmm = now.toTimeString().slice(0, 5), local = now.toLocaleDateString("sv");
    for (const { id, name, state: S } of all) {
      const r = S.reminder;
      if (!r?.on || !/^\d\d:\d\d$/.test(r.time || "") || hhmm < r.time) continue;
      // los domingos, a la misma hora, el resumen de la semana
      if (now.getDay() === 0 && weekly.get(id) !== local && Notification.isSupported()) {
        weekly.set(id, local);
        const sum = weekSummary(S, now);
        if (sum.practiced) {
          const w = new Notification({ title: all.length > 1 ? `${name} · Tu semana en B2 Coach` : "Tu semana en B2 Coach", body: summaryText(sum) });
          w.on("click", () => open("plan")); w.show();
        }
      }
      if (notified.get(id) === local) continue;
      notified.set(id, local);
      // mismo cálculo de día que la app
      const day = Math.max(0, Math.floor((Date.parse(now.toISOString().slice(0, 10)) - Date.parse(S.start)) / 864e5));
      const done = S.days?.[`d${day}`] || {}, left = DAILY.filter((t) => !done[t.id]).map((t) => t.label);
      if (!left.length || day >= 84 || !Notification.isSupported()) continue;
      const title = left.length === DAILY.length ? "Tu sesión de inglés de hoy te espera" : "Casi terminas la sesión de hoy";
      const n = new Notification({
        title: all.length > 1 ? `${name} · ${title}` : title,
        body: `Te falta: ${left.join(", ")}. Pulsa para empezar.`,
      });
      n.on("click", () => open("plan"));
      n.show();
    }
  };
  check();
  setInterval(check, 60000);
});

// con el recordatorio activo, cerrar la ventana deja la app en segundo plano (⌘Q la cierra del todo)
app.on("window-all-closed", async () => {
  const { allStates } = await import("../server.mjs");
  if (!allStates().some(({ state }) => state.reminder?.on)) app.quit();
});
