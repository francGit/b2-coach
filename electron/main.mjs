import { app, BrowserWindow, dialog, Notification, session, shell } from "electron";
import { copyFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// claves: ~/Library/Application Support/B2 Coach/.env (se crea desde la plantilla la primera vez)
const envFile = path.join(app.getPath("userData"), ".env");
function loadEnv() {
  if (!existsSync(envFile)) copyFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../.env.example"), envFile);
  process.loadEnvFile(envFile);
  return Boolean(process.env.GEMINI_API_KEY || process.env.ANTHROPIC_API_KEY);
}

app.whenReady().then(async () => {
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
    win = new BrowserWindow({ width: 1100, height: 820, title: "B2 Coach", backgroundColor: "#f7f7f4" });
    win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: "deny" }; });
    win.loadURL(`http://localhost:${port}/#${hash}`);
  };
  app.on("activate", () => open());
  // abierta al iniciar sesión solo para el recordatorio: sin ventana
  if (!app.getLoginItemSettings().wasOpenedAsHidden) open();

  // ---------- recordatorio diario ----------
  // la configuración vive en el progreso (SQLite): reminder = { on, time: "HH:MM", atLogin }
  const { DAILY } = await import("../public/plan.js");
  const notified = new Map(); let loginItem; // perfil → día ya avisado
  const check = () => {
    const all = server.allStates();
    const atLogin = all.some(({ state: r }) => r.reminder?.on && r.reminder.atLogin);
    if (app.isPackaged && atLogin !== loginItem) { app.setLoginItemSettings({ openAtLogin: atLogin, openAsHidden: true }); loginItem = atLogin; }
    const now = new Date(), hhmm = now.toTimeString().slice(0, 5), local = now.toLocaleDateString("sv");
    for (const { id, name, state: S } of all) {
      const r = S.reminder;
      if (!r?.on || !/^\d\d:\d\d$/.test(r.time || "") || hhmm < r.time || notified.get(id) === local) continue;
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
