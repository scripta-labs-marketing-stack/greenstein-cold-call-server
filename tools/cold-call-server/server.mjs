#!/usr/bin/env node
// Server für die Cold-Call-Erweiterung: nimmt eine Domain von der Erweiterung entgegen,
// ruft optional DataForSEO auf (Budget-Deckel + Cache gelten weiter) und gibt kompakte
// Kennzahlen zurück. Zugangsdaten kommen ausschließlich aus Umgebungsvariablen und werden
// nie an die Erweiterung oder den Browser weitergereicht.
import { createServer } from 'node:http';
import { connect as tlsConnect } from 'node:tls';
import { post, results, budgetStatus, BudgetExceeded } from '../dataforseo.mjs';

const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '0.0.0.0';
const LOCATION_CODE = 2276; // Deutschland
const LANGUAGE_CODE = 'de';

// Per Umgebungsvariable steuerbar, damit DataForSEO nur aktiv ist, wenn gewünscht.
const LOOKUP_ENABLED = process.env.DATAFORSEO_LOGIN && process.env.DATAFORSEO_PASSWORD;

function normalizeDomain(input) {
    let d = (input || '').trim();
    d = d.replace(/^https?:\/\//i, '').replace(/^www\./i, '');
    d = d.split('/')[0].split('?')[0].split('#')[0];
    return d.toLowerCase();
}

function send(res, status, body) {
    const headers = {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type',
    };
    if (status === 204) {
          res.writeHead(204, headers);
          return res.end();
    }
    res.writeHead(status, { ...headers, 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(body));
}

async function handleLookup(domain, res) {
    if (!LOOKUP_ENABLED) {
          return send(res, 200, {
                  domain,
                  ok: false,
                  error: 'Google-Sichtbarkeit ist auf diesem Server nicht eingerichtet (keine DataForSEO-Zugangsdaten hinterlegt).',
          });
    }
    try {
          const data = await post(
                  'dataforseo_labs/google/domain_rank_overview/live',
                  [{ target: domain, location_code: LOCATION_CODE, language_code: LANGUAGE_CODE }],
            { estimate: 0.02, maxAgeDays: 14 },
                );
          const organic = results(data)[0]?.items?.[0]?.metrics?.organic ?? null;

      if (!organic) {
              return send(res, 200, { domain, ok: true, organic: null, note: 'Keine organischen Daten gefunden (sehr kleine/neue Domain?).' });
      }

      const top10 = (organic.pos_1 || 0) + (organic.pos_2_3 || 0) + (organic.pos_4_10 || 0);
          send(res, 200, {
                  domain,
                  ok: true,
                  organic: {
                            geschaetzterTrafficMonat: Math.round(organic.etv || 0),
                            adsGegenwertMonatUSD: Math.round(organic.estimated_paid_traffic_cost || 0),
                            keywordsGesamt: organic.count || 0,
                            keywordsTop10: top10,
                            keywordsPos11bis20: organic.pos_11_20 || 0,
                  },
          });
    } catch (err) {
          if (err instanceof BudgetExceeded) return send(res, 429, { ok: false, error: err.message });
          send(res, 500, { ok: false, error: String(err?.message || err) });
    }
}

// Reiner Passiv-Check der öffentlichen Seite selbst (TLS-Handshake + normale GET-Abrufe) -
// kein DataForSEO, kein Budget, keine Kosten. Kein Login, keine Angriffs-Eingaben.
async function fetchWithTimeout(url, { method = 'GET', timeoutMs = 4000 } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
          return await fetch(url, { method, redirect: 'follow', signal: controller.signal });
    } finally {
          clearTimeout(timer);
    }
}

function checkTls(domain, timeoutMs = 4000) {
    return new Promise((resolve) => {
          let done = false;
          const finish = (value) => {
                  if (done) return;
                  done = true;
                  resolve(value);
          };
          const socket = tlsConnect({ host: domain, port: 443, servername: domain, timeout: timeoutMs, rejectUnauthorized: false }, () => {
                  const cert = socket.getPeerCertificate();
                  const protocol = socket.getProtocol();
                  socket.end();
                  if (!cert || !cert.valid_to) return finish(null);
                  const validTo = new Date(cert.valid_to);
                  finish({
                            gueltigBis: validTo.toISOString().slice(0, 10),
                            tageVerbleibend: Math.ceil((validTo.getTime() - Date.now()) / 86400000),
                            aussteller: cert.issuer?.O || cert.issuer?.CN || '',
                            protokoll: protocol,
                  });
          });
          socket.on('timeout', () => { socket.destroy(); finish(null); });
          socket.on('error', () => finish(null));
    });
}

async function handleTechcheck(domain, res) {
    const out = { domain, ok: true };

  out.tls = await checkTls(domain).catch(() => null);

  try {
        const home = await fetchWithTimeout(`https://${domain}/`);
        const h = home.headers;
        out.headers = {
                hsts: h.has('strict-transport-security'),
                csp: h.has('content-security-policy'),
                xfo: h.has('x-frame-options'),
                xcto: h.has('x-content-type-options'),
                referrerPolicy: h.has('referrer-policy'),
                serverLeak: h.get('server') || h.get('x-powered-by') || null,
        };
  } catch {
        out.headers = null;
  }

  const probe = (path) => fetchWithTimeout(`https://${domain}/${path}`, { method: 'GET', timeoutMs: 3000 }).then((r) => r.ok).catch(() => false);
    const [robotsTxt, sitemapXml, llmsTxt] = await Promise.all([probe('robots.txt'), probe('sitemap.xml'), probe('llms.txt')]);
    out.robotsTxt = robotsTxt;
    out.sitemapXml = sitemapXml;
    out.llmsTxt = llmsTxt;

  send(res, 200, out);
}

const server = createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || HOST + ':' + PORT}`);
    if (req.method === 'OPTIONS') return send(res, 204, {});
    if (url.pathname === '/health') return send(res, 200, { ok: true });
    if (url.pathname === '/budget') return send(res, 200, budgetStatus());
    if (url.pathname === '/lookup') {
          const domain = normalizeDomain(url.searchParams.get('domain'));
          if (!domain) return send(res, 400, { ok: false, error: 'domain fehlt' });
          return handleLookup(domain, res);
    }
    if (url.pathname === '/techcheck') {
          const domain = normalizeDomain(url.searchParams.get('domain'));
          if (!domain) return send(res, 400, { ok: false, error: 'domain fehlt' });
          return handleTechcheck(domain, res);
    }
    send(res, 404, { ok: false, error: 'unbekannter Pfad' });
});

server.listen(PORT, HOST, () => {
    console.log(`Cold-Call-Server laeuft auf http://${HOST}:${PORT} (PID ${process.pid})`);
});
