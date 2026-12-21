/**
 * Test de charge de l'API avec autocannon (sur la base Atlas réelle).
 * Simule des utilisateurs simultanés qui consultent la liste des incidents, les indicateurs
 * et leurs notifications. Les écritures ne sont pas testées pour ne pas polluer la base.
 *
 *   npm run load-test                      # 50 connexions, 30 s par scénario
 *   npm run load-test -- --connections 100 --duration 60
 *
 * Identifiants : LOAD_EMAIL / LOAD_PASSWORD (par défaut le compte superviseur de démo).
 */
import autocannon from 'autocannon';
import { writeFileSync, mkdirSync } from 'node:fs';

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : def;
};
const BASE = arg('url', process.env.LOAD_URL ?? 'http://127.0.0.1:3000');
const connections = Number(arg('connections', 50));
const duration = Number(arg('duration', 30));

const login = await fetch(`${BASE}/auth/login`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ email: process.env.LOAD_EMAIL ?? 'superviseur@safelens.tn', password: process.env.LOAD_PASSWORD ?? 'Demo@2026' }),
});
if (!login.ok) throw new Error(`Connexion impossible (${login.status})`);
const { accessToken } = await login.json();
const headers = { Authorization: `Bearer ${accessToken}` };

const scenarios = [
  { name: 'GET /health', path: '/health', headers: {} },
  { name: 'GET /incidents (liste)', path: '/incidents?limit=20' },
  { name: 'GET /incidents/stats/overview', path: '/incidents/stats/overview' },
  { name: 'GET /notifications', path: '/notifications' },
];

const results = [];
for (const s of scenarios) {
  const r = await autocannon({ url: BASE + s.path, connections, duration, headers: s.headers ?? headers });
  const row = {
    scenario: s.name,
    requests_per_s: Math.round(r.requests.average),
    latency_ms: { p50: r.latency.p50, p90: r.latency.p90, p99: r.latency.p99, max: r.latency.max },
    total: r.requests.total,
    errors: r.errors + r.timeouts + (r.non2xx ?? 0),
  };
  results.push(row);
  console.log(`${s.name.padEnd(32)} ${String(row.requests_per_s).padStart(5)} req/s  p50 ${row.latency_ms.p50} ms  p99 ${row.latency_ms.p99} ms  erreurs ${row.errors}`);
}
mkdirSync('reports', { recursive: true });
const out = `reports/load-test-${new Date().toISOString().slice(0, 10)}.json`;
writeFileSync(out, JSON.stringify({ base: BASE, connections, duration, results }, null, 2));
console.log(`→ ${out}`);
