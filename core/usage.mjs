// Consumo de IA: una fila por llamada (proveedor, modelo, tokens, tiempo, si falló y para qué función).
// Sin dependencias de Node: lo usan el servidor del Mac (guarda en ai-usage.jsonl) y la app de Android (localStorage).
// Mismo módulo en Dev Coach y B2 Coach.
export const USAGE_LABELS = {
  claude: "Claude (tu suscripción)", geminicli: "Gemini (tu cuenta de Google)", gemini: "Gemini (clave API)",
  groq: "Groq", cerebras: "Cerebras", openrouter: "OpenRouter", anthropic: "Claude (clave API)",
};
const MAX = 5000;
const n = (x) => (Number.isFinite(+x) ? Math.round(+x) : 0);

// load: filas guardadas; persist(row, rows): guardar; context(): datos extra de la llamada (en el Mac, la función/ruta)
export function createUsage({ load = [], persist = () => {}, context = () => ({}) } = {}) {
  const rows = load.slice(-MAX);
  function record(r) {
    const row = { t: new Date().toISOString(), ...context(), ...r };
    rows.push(row);
    if (rows.length > MAX) rows.splice(0, rows.length - MAX);
    try { persist(row, rows); } catch {}
  }
  // envuelve un proveedor { system, messages, schema } → respuesta. El proveedor deja modelo y tokens en args.usage
  const meter = (provider, fn) => async (args) => {
    const slot = {}, t0 = Date.now();
    try {
      const out = await fn({ ...args, usage: slot });
      record({ provider, ...slot, ms: Date.now() - t0, ok: true });
      return out;
    } catch (e) {
      // «skip» = ese proveedor no hace este tipo de petición (audio): no es un fallo
      if (e.code !== "skip") record({ provider, ...slot, ms: Date.now() - t0, ok: false, error: String(e.message || e).slice(0, 200) });
      throw e;
    }
  };
  // resumen de los últimos `days` días (0 = todo)
  function summary(days = 7) {
    const since = days ? Date.now() - days * 864e5 : 0;
    const list = rows.filter((r) => Date.parse(r.t) >= since);
    const group = (key) => {
      const m = new Map();
      for (const r of list) {
        const k = key(r), g = m.get(k) || { calls: 0, ok: 0, fail: 0, input: 0, output: 0, ms: 0, cost_usd: 0, last: "" };
        g.calls++; r.ok ? g.ok++ : g.fail++;
        g.input += n(r.input); g.output += n(r.output); g.ms += n(r.ms); g.cost_usd += +r.cost_usd || 0; g.last = r.t;
        m.set(k, g);
      }
      return [...m].map(([k, g]) => ({ key: k, ...g, avgMs: g.calls ? Math.round(g.ms / g.calls) : 0 })).sort((a, b) => b.calls - a.calls);
    };
    const [total = { calls: 0, ok: 0, fail: 0, input: 0, output: 0, avgMs: 0, cost_usd: 0 }] = group(() => "all");
    return {
      days, first: rows[0]?.t || null, total,
      byModel: group((r) => `${r.provider}|${r.model || "—"}`).map((g) => {
        const [provider, model] = g.key.split("|");
        return { ...g, provider, label: USAGE_LABELS[provider] || provider, model };
      }),
      byRoute: group((r) => r.route || "app"),
      byDay: group((r) => r.t.slice(0, 10)).sort((a, b) => a.key.localeCompare(b.key)),
      recent: list.slice(-20).reverse().map((r) => ({ ...r, label: USAGE_LABELS[r.provider] || r.provider })),
    };
  }
  return { record, meter, summary, clear: () => rows.splice(0), rows };
}
