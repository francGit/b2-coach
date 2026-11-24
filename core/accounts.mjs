// IA con tu cuenta, como lpm: los programas oficiales en modo no interactivo, con la sesión que ya iniciaste.
// Claude Code (`claude -p`, suscripción Pro/Max) y Antigravity CLI (`agy -p`, Gemini con tu cuenta de Google; Gemini CLI
// ya no acepta cuentas personales desde junio de 2026). Sin herramientas ni MCP,
// en una carpeta temporal vacía y sin claves de API en el entorno, para que usen tu login y no cobren por API.
// Mismo módulo en Dev Coach y B2 Coach (solo servidor: Node).
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";

const jsonIn = (t) => { const s = t.replace(/^\s*```(?:json)?\s*|\s*```\s*$/g, ""); try { return JSON.parse(s); } catch { const a = s.indexOf("{"), b = s.lastIndexOf("}"); return JSON.parse(s.slice(a, b + 1)); } };

export const ACCOUNT_LABELS = { claude: "Claude (tu suscripción)", geminicli: "Gemini (tu cuenta de Google)" };
const findBin = (env, name) => [process.env[env], path.join(os.homedir(), ".local/bin", name), `/opt/homebrew/bin/${name}`, `/usr/local/bin/${name}`].find((p) => p && existsSync(p));
const CLI = {
  // bin se busca cada vez: si lo instalas con la app abierta, se detecta sin reiniciar
  claude: { get bin() { return findBin("CLAUDE_CLI", "claude"); }, login: (b) => `"${b}" /login`, install: "curl -fsSL https://claude.ai/install.sh | bash" },
  geminicli: { get bin() { return findBin("ANTIGRAVITY_CLI", "agy"); }, login: (b) => `"${b}"`, install: "brew install --cask antigravity-cli" },
};
const CLI_DIR = mkdtempSync(path.join(os.tmpdir(), "coach-ai-"));
const cliOff = (n) => (n === "claude" ? process.env.CLAUDE_SUBSCRIPTION === "0" : process.env.GEMINI_ACCOUNT === "0");
const cliOn = (n) => Boolean(CLI[n].bin) && !cliOff(n);
const firstCli = () => (process.env.AI_FIRST === "gemini" ? "geminicli" : "claude");
const err = (msg, status, code) => Object.assign(new Error(msg), { status, code });
const transcript = (messages) => (messages.length === 1 ? messages[0].content
  : `Conversation so far:\n${messages.slice(0, -1).map((m) => `${m.role === "user" ? "USER" : "YOU"}: ${m.content}`).join("\n")}\n\nReply to the last USER message as YOU (only your reply):\nUSER: ${messages.at(-1).content}`);
function run(bin, args, input, env, label) {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { cwd: CLI_DIR, env, stdio: ["pipe", "pipe", "pipe"] });
    let out = "", errOut = "";
    const timer = setTimeout(() => { p.kill(); reject(err(`${label} no respondió a tiempo.`, 504)); }, 150000);
    p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (errOut += d));
    p.on("error", (e) => { clearTimeout(timer); reject(err(`${label}: ${e.message}`, 502)); });
    p.on("close", () => { clearTimeout(timer); resolve({ out, errOut }); });
    p.stdin.end(input);
  });
}
const status = (msg) => (/log ?in|auth|credential|sign in|oauth/i.test(msg) ? 401 : /limit|usage|quota|exhausted|overloaded|capacity|429|503/i.test(msg) ? 429 : 502);
async function claudeCli({ system, messages, schema, usage }) {
  if (messages.some((m) => Array.isArray(m.content))) throw err("Claude no recibe audio aquí.", 415, "skip");
  const model = process.env.CLAUDE_CLI_MODEL || "sonnet";
  if (usage) usage.model = model;
  const args = ["-p", "--output-format", "json", "--model", model, "--tools", "", "--strict-mcp-config", "--setting-sources", "", "--no-session-persistence"];
  if (system) args.push("--system-prompt", system);
  if (schema) { const { $schema, ...js } = z.toJSONSchema(schema); args.push("--json-schema", JSON.stringify(js)); }
  const { ANTHROPIC_API_KEY, ...env } = process.env;
  const { out, errOut } = await run(CLI.claude.bin, args, transcript(messages), env, "Claude");
  let d; try { d = JSON.parse(out); } catch { throw err(`Claude: ${(errOut || out).trim().slice(0, 300) || "sin respuesta"}`, 502); }
  // tokens y coste equivalente en API (con la suscripción no se cobra)
  const u = d.usage || {};
  if (usage) Object.assign(usage, { model: Object.keys(d.modelUsage || {})[0] || model, input: (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0), output: u.output_tokens || 0, cost_usd: d.total_cost_usd || 0 });
  if (d.is_error) { const msg = String(d.result || d.subtype || "error"); throw err(`Claude: ${msg.slice(0, 300)}`, status(msg)); }
  if (!schema) return String(d.result || "").trim();
  try { return schema.parse(d.structured_output ?? jsonIn(d.result)); } catch (e) { throw err(`Claude devolvió un JSON que no cuadra: ${e.message.slice(0, 200)}`, 502); }
}
// Antigravity no lee stdin ni tiene opción de system prompt: todo va en el argumento. Salida estructurada con
// --json-schema (validada además con zod), en sandbox y con un modelo rápido
async function geminiCli({ system, messages, schema, usage }) {
  // Gemini 4 Hydrogen (Low): rápido (~15 s en un ejercicio; el predeterminado tarda el doble). GEMINI_CLI_MODEL lo cambia
  const model = process.env.GEMINI_CLI_MODEL || "gemini-4-hydrogen-low";
  if (usage) usage.model = model;
  if (messages.some((m) => Array.isArray(m.content))) throw err("Gemini (Antigravity) no recibe audio aquí.", 415, "skip");
  const prompt = `SYSTEM INSTRUCTIONS (follow them; do not use tools or files):\n${system || "You are a helpful assistant."}\n\n${transcript(messages)}`;
  // el modelo ya lleva el esfuerzo en el nombre (…-low/-medium/-high): con --model no se pasa --effort
  const args = ["-p", prompt, "--output-format", "json", "--sandbox", "--print-timeout", "140s", "--model", model];
  if (schema) { const { $schema, ...js } = z.toJSONSchema(schema); args.push("--json-schema", JSON.stringify(js)); }
  const { GEMINI_API_KEY, GOOGLE_API_KEY, ...env } = process.env;
  const { out, errOut } = await run(CLI.geminicli.bin, args, "", env, "Gemini");
  let d; try { d = JSON.parse(out.slice(out.indexOf("{"))); } catch { const msg = (errOut || out).trim(); throw err(`Gemini: ${msg.slice(-300) || "sin respuesta"}`, status(msg)); }
  if (usage && d.usage) Object.assign(usage, { input: d.usage.input_tokens || 0, output: (d.usage.output_tokens || 0) + (d.usage.thinking_tokens || 0) });
  if (d.status !== "SUCCESS") { const msg = String(d.error?.message || d.error || d.response || d.status); throw err(`Gemini: ${msg.slice(0, 300)}`, status(msg)); }
  if (!schema) return String(d.response || "").trim();
  try { return schema.parse(d.structured_output ?? jsonIn(d.response)); } catch (e) { throw err(`Gemini devolvió un JSON que no cuadra: ${e.message.slice(0, 200)}`, 502); }
}
const CLI_FN = { claude: claudeCli, geminicli: geminiCli };

// cuentas instaladas y activas, la elegida primero (AI_FIRST) y la otra de respaldo: [[id, fn], ...]
export const accounts = () => (firstCli() === "claude" ? ["claude", "geminicli"] : ["geminicli", "claude"]).filter(cliOn).map((n) => [n, CLI_FN[n]]);
export const anyAccount = () => cliOn("claude") || cliOn("geminicli");

// cambia variables del .env (y del proceso)
export async function setEnv(file, vars) {
  let env = existsSync(file) ? readFileSync(file, "utf8") : "";
  for (const [name, val] of Object.entries(vars)) {
    const line = `${name}=${val}`, re = new RegExp(`^${name}=.*$`, "m");
    env = val ? (re.test(env) ? env.replace(re, line) : `${env.replace(/\n?$/, "\n")}${line}\n`) : env.replace(new RegExp(`^${name}=.*\n?`, "m"), "");
    if (val) process.env[name] = val; else delete process.env[name];
  }
  await writeFile(file, env, { mode: 0o600 });
}

// Ajustes → conexión con tu cuenta: estado, elegir cuál va primero, iniciar sesión (abre Terminal) y probar.
// Devuelve null si la petición no es de cuentas (para que la app atienda lo suyo). onChange: rehacer la cadena
export async function accountRoute(b, { envFile, onChange }) {
  if (CLI_FN[b.test]) {
    if (!cliOn(b.test)) throw err(`${ACCOUNT_LABELS[b.test]} no está instalado.`, 400);
    const r = await CLI_FN[b.test]({ messages: [{ role: "user", content: "Reply with the single word: ok" }] });
    if (!/ok/i.test(r)) throw err(`${ACCOUNT_LABELS[b.test]} respondió algo raro.`, 502);
    return { ok: true };
  }
  // abre Terminal con el inicio de sesión del programa oficial (o su instalación si falta); solo comandos fijos
  if (CLI[b.login]) {
    const c = CLI[b.login], cmd = c.bin ? c.login(c.bin) : `${c.install} && ${b.login === "claude" ? "claude /login" : "gemini"}`;
    spawn("osascript", ["-e", 'tell application "Terminal" to activate', "-e", `tell application "Terminal" to do script ${JSON.stringify(cmd)}`], { stdio: "ignore" }).unref();
    return { opened: true };
  }
  if (b.first) { await setEnv(envFile, { AI_FIRST: b.first === "gemini" ? "gemini" : "claude" }); onChange?.(); }
  return null;
}
export const accountStatus = () => ({
  first: firstCli() === "claude" ? "claude" : "gemini",
  accounts: ["claude", "geminicli"].map((n) => ({ id: n, label: ACCOUNT_LABELS[n], found: Boolean(CLI[n].bin), on: cliOn(n) })),
});
