// Resumen semanal: los últimos 7 días comparados con los 7 anteriores.
// Lo usan la app (pestaña Progreso) y Electron (aviso del domingo), por eso no toca el DOM.
import { DAILY } from "./plan.js";

const DAY = 864e5;
const SKILLS = [
  { label: "Habla", log: (S) => S.sessions, val: (e) => e.score, main: true },
  { label: "Escucha", log: (S) => S.listenLog, val: (e) => e.pct, main: true },
  { label: "Pronunciación", log: (S) => S.pronLog, val: (e) => e.score, main: true },
  { label: "Lectura", log: (S) => S.readLog, val: (e) => e.pct },
  { label: "Escritura", log: (S) => S.writeLog, val: (e) => e.score },
];
const avg = (v) => (v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : null);

// días como la app: fechas ISO (UTC) desde S.start
export function weekSummary(S, now = new Date()) {
  const end = Date.parse(now.toISOString().slice(0, 10)) + DAY; // mañana, exclusivo
  const inRange = (e, from, to) => { const t = Date.parse(e.date); return t >= from && t < to; };
  const skills = SKILLS.map((k) => {
    const log = k.log(S) || [];
    const cur = log.filter((e) => inRange(e, end - 7 * DAY, end)).map(k.val);
    const prev = log.filter((e) => inRange(e, end - 14 * DAY, end - 7 * DAY)).map(k.val);
    return { label: k.label, main: k.main, n: cur.length, cur: avg(cur), prev: avg(prev) };
  }).filter((k) => k.main || k.n || k.prev != null);
  const start = Date.parse(S.start);
  let full = 0, practiced = 0, days = 0;
  for (let t = end - 7 * DAY; t < end; t += DAY) {
    const i = Math.floor((t - start) / DAY);
    if (i < 0) continue;
    days++;
    const d = S.days?.[`d${i}`] || {};
    if (DAILY.every((x) => d[x.id])) full++;
    if (Object.keys(d).length) practiced++;
  }
  const exams = (S.exams || []).filter((e) => inRange(e, end - 7 * DAY, end));
  // enfoque: una habilidad principal sin práctica, o la de media más baja
  const main = skills.filter((k) => k.main);
  const idle = main.find((k) => !k.n);
  const weakest = main.filter((k) => k.n).sort((a, b) => a.cur - b.cur)[0];
  const focus = idle ? { label: idle.label, why: "no la practicaste esta semana" }
    : weakest ? { label: weakest.label, why: `es tu media más baja (${weakest.cur})` } : null;
  return { days, full, practiced, skills, exams, focus };
}

const delta = (k) => (k.cur == null || k.prev == null ? "" : k.cur === k.prev ? " (=)" : ` (${k.cur > k.prev ? "+" : "−"}${Math.abs(k.cur - k.prev)})`);
// una línea para la notificación
export function summaryText(sum) {
  const sk = sum.skills.filter((k) => k.cur != null).map((k) => `${k.label} ${k.cur}${delta(k)}`).join(" · ");
  return `${sum.full} de ${sum.days || 7} días completos${sk ? ` · ${sk}` : ""}${sum.focus ? `. Enfoque: ${sum.focus.label}.` : ""}`;
}
export { delta as summaryDelta };
