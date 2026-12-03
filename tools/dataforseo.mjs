// DataForSEO-REST-Client mit Antwort-Cache und hartem Budget-Deckel.
// Zugangsdaten kommen aus Umgebungsvariablen DATAFORSEO_LOGIN / DATAFORSEO_PASSWORD
// (auf dem Hosting-Dienst gesetzt, nie im Repo).
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CONFIG_DIR, dataPath, readEnvFile, readJson, writeJson } from './common.mjs';

const API = 'https://api.dataforseo.com/v3/';
const env = { ...readEnvFile(join(CONFIG_DIR, 'dataforseo.env')), ...process.env };
const SPEND_LOG = dataPath('spend.jsonl');

function authHeader() {
    const login = env.DATAFORSEO_LOGIN;
    const password = env.DATAFORSEO_PASSWORD;
    if (!login || !password) {
          throw new Error('DataForSEO-Zugangsdaten fehlen (DATAFORSEO_LOGIN / DATAFORSEO_PASSWORD)');
    }
    return 'Basic ' + Buffer.from(`${login}:${password}`).toString('base64');
}

function spendEntries() {
    if (!existsSync(SPEND_LOG)) return [];
    return readFileSync(SPEND_LOG, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

export function budgetStatus() {
    const entries = spendEntries();
    const month = new Date().toISOString().slice(0, 7);
    const firstMonth = entries[0]?.ts.slice(0, 7) ?? month;
    const limit = Number(month === firstMonth ? env.DATAFORSEO_BUDGET_INITIAL_USD ?? 30 : env.DATAFORSEO_BUDGET_MONTHLY_USD ?? 10);
    const spent = entries.filter((e) => e.ts.startsWith(month)).reduce((a, e) => a + e.cost, 0);
    return { month, limit, spent, left: limit - spent };
}

export class BudgetExceeded extends Error {}

export async function post(endpoint, tasks, { estimate = 0.05, maxAgeDays = 25, dryRun = false } = {}) {
    const key = createHash('sha256').update(endpoint + JSON.stringify(tasks)).digest('hex').slice(0, 24);
    const cachePath = dataPath('raw', endpoint.replace(/\//g, '_'), `${key}.json`);
    const cached = readJson(cachePath);
    if (cached && Date.now() - cached._fetched < maxAgeDays * 864e5) return cached.data;

  const b = budgetStatus();
    if (dryRun) return { dryRun: true, endpoint, estimate };
    if (estimate > b.left) {
          throw new BudgetExceeded(`Budget ${b.month}: ${b.spent.toFixed(2)} von ${b.limit} $ verbraucht, Anfrage (~${estimate} $) abgebrochen`);
    }

  const res = await fetch(API + endpoint, {
        method: 'POST',
        headers: { Authorization: authHeader(), 'Content-Type': 'application/json' },
        body: JSON.stringify(tasks),
  });
    if (!res.ok) throw new Error(`DataForSEO ${endpoint}: HTTP ${res.status}`);
    const data = await res.json();
    if (data.status_code !== 20000) throw new Error(`DataForSEO ${endpoint}: ${data.status_code} ${data.status_message}`);

  appendFileSync(SPEND_LOG, JSON.stringify({ ts: new Date().toISOString(), endpoint, cost: data.cost || 0 }) + '\n');
    const failed = (data.tasks || []).filter((t) => t.status_code !== 20000);
    if (failed.length) console.warn(`  Warnung ${endpoint}: ${failed.length} Task(s) fehlgeschlagen - ${failed[0].status_message}`);
    else writeJson(cachePath, { _fetched: Date.now(), data });
    return data;
}

export async function get(endpoint) {
    const res = await fetch(API + endpoint, { headers: { Authorization: authHeader() } });
    if (!res.ok) throw new Error(`DataForSEO ${endpoint}: HTTP ${res.status}`);
    return res.json();
}

export const results = (data) => (data.tasks || []).flatMap((t) => t.result || []);
