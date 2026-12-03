// Kleine Datei-Helfer fuer dataforseo.mjs. Reine Dateisystem-Hilfsfunktionen.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

export const CONFIG_DIR = join(homedir(), '.config', 'greenstein-seo');

const KIT_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = join(KIT_ROOT, '.dataforseo-cache');

export function dataPath(...parts) {
    const path = join(DATA_DIR, ...parts);
    mkdirSync(dirname(path), { recursive: true });
    return path;
}

export function readEnvFile(path) {
    if (!existsSync(path)) return {};
    const out = {};
    for (const line of readFileSync(path, 'utf8').split('\n')) {
          const trimmed = line.trim();
          if (!trimmed || trimmed.startsWith('#')) continue;
          const eq = trimmed.indexOf('=');
          if (eq === -1) continue;
          out[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim();
    }
    return out;
}

export function readJson(path) {
    if (!existsSync(path)) return null;
    try {
          return JSON.parse(readFileSync(path, 'utf8'));
    } catch {
          return null;
    }
}

export function writeJson(path, data) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(data));
}
