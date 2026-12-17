/**
 * api/ppc-collab.js
 * GET  /api/ppc-collab?brand=<brand>
 * POST /api/ppc-collab   Body: { brand, kind, data }
 *
 * Added 2026-12-17 per Jaclyn — storage for the PPC page's "Ads ↔ Brand
 * Team" tab (weekly ads update, test log, questions & ideas), the PPC
 * analysis run log (who ran it and when, for accountability), and
 * campaign-type overrides for the "like for like" comparisons.
 *
 * Lives on the SHEET_INSIGHTS workbook (same one as the ppc_strategy tab),
 * one tab per kind, shared by every brand (brand column). APPEND-ONLY on
 * purpose: editing something appends a new row with the same id, and
 * reads keep only the newest row per id. Nothing is ever overwritten, so
 * the history of who changed what stays in the sheet.
 *
 * The dashboard reads through this endpoint (GET), not by CSV gid, so the
 * tabs can be created on first write without anyone looking up gids.
 *
 * Creative Tracker (kind "creative") — ADDED 2026-12-17 per Jaclyn. Lives
 * on its own workbook, "Newderm - Ads Creative Tracker" (SHEET_CREATIVE_TRACKER
 * env var if set, otherwise the ID below — a sheet ID is not a secret), one
 * tab per brand (e.g. "evolis") so the creative team can read their own
 * brand's list straight from the sheet. Same append-only rule as above.
 */
const crypto = require('crypto');
const { ensureTab, appendRows, readRows, getSheetsToken } = require('./config/_sheets_client');
const sheets = require('./config/sheets');
const { SHEET_CREATIVE_TRACKER, CREATIVE_HEADERS, CREATIVE_CARRY_FIELDS, ensureCreativeHeader, sendCreativeEmail } = require('./_creative-email');

const KINDS = {
  creative: {
    sheet: () => SHEET_CREATIVE_TRACKER,
    tab: brand => brand,
    headers: CREATIVE_HEADERS, // see _creative-email.js (adds ads_reply / ads_replied_at / reminder_sent_at)
  },
  update: {
    tab: 'ppc_weekly_updates',
    headers: ['id', 'brand', 'week_of', 'changed', 'testing', 'working', 'help_needed', 'author', 'saved_at'],
  },
  test: {
    tab: 'ppc_test_log',
    headers: ['id', 'brand', 'test_kind', 'test_name', 'campaign', 'question', 'success_looks_like', 'decision_date', 'status', 'owner', 'result_note', 'author', 'saved_at'],
  },
  question: {
    tab: 'ppc_questions',
    headers: ['id', 'brand', 'question', 'asked_by', 'for_team', 'answer', 'answered_by', 'status', 'author', 'saved_at'],
  },
  run: {
    tab: 'ppc_analysis_runs',
    headers: ['id', 'brand', 'run_by', 'data_through', 'sku_count', 'status', 'note', 'author', 'saved_at'],
  },
  tag: {
    tab: 'ppc_campaign_tags',
    headers: ['id', 'brand', 'campaign_id', 'campaign_name', 'campaign_type', 'goal', 'author', 'saved_at'],
  },
};

const MAX_FIELD = 4000; // keep any one cell readable and well under Sheets' limits

function clean(v) {
  if (v === null || v === undefined) return '';
  return String(v).replace(/\r\n/g, '\n').slice(0, MAX_FIELD);
}

// Newest row per id (rows are append-only; saved_at is ISO, so text sort works).
function latestById(rows) {
  const byId = {};
  for (const r of rows) {
    if (!r || !r.id) continue;
    const prev = byId[r.id];
    if (!prev || String(r.saved_at || '') >= String(prev.saved_at || '')) byId[r.id] = r;
  }
  return Object.values(byId).sort((a, b) => String(b.saved_at || '').localeCompare(String(a.saved_at || '')));
}

const sheetFor = (cfg, fallback) => (cfg.sheet ? cfg.sheet() : fallback);
const tabFor = (cfg, brand) => (typeof cfg.tab === 'function' ? cfg.tab(brand) : cfg.tab);

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.status(200).end();

  // Falls back to the shared insights workbook (same one as the ppc_strategy
  // tab) when this project has no SHEET_INSIGHTS env var.
  const sheetId = sheets.insights || '1FPy4Upzf8-S8TovDwPEPul2CHxzK8MGOYtRPOohTPwg';
  if (!sheetId) return res.status(500).json({ error: 'SHEET_INSIGHTS is not configured' });

  try {
    if (req.method === 'GET') {
      const brand = String(req.query.brand || '').trim().toLowerCase();
      if (!brand) return res.status(400).json({ error: 'Missing brand' });
      const out = {};
      for (const [kind, cfg] of Object.entries(KINDS)) {
        // A tab that doesn't exist yet (nothing saved) reads as empty, not an error.
        const rows = await readRows(sheetFor(cfg, sheetId), tabFor(cfg, brand)).catch(() => []);
        out[kind] = latestById(rows.filter(r => String(r.brand || '').toLowerCase() === brand));
      }
      return res.status(200).json({ ok: true, brand, ...out });
    }

    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

    const { brand, kind, data } = req.body || {};
    const cfg = KINDS[kind];
    if (!brand || !cfg || !data || typeof data !== 'object') {
      return res.status(400).json({ error: 'Need brand, a known kind (' + Object.keys(KINDS).join(', ') + ') and data' });
    }
    const row = { ...data };
    const isNew = !clean(data.id);
    row.id = clean(data.id) || crypto.randomUUID();
    row.brand = String(brand).trim().toLowerCase();
    row.saved_at = new Date().toISOString();
    if (!clean(row.author)) return res.status(400).json({ error: 'Add your name so the team knows who saved this' });

    const sid = sheetFor(cfg, sheetId), tab = tabFor(cfg, row.brand);
    if (!/^[a-z0-9 _-]{1,60}$/.test(tab)) return res.status(400).json({ error: 'Unexpected brand name' });
    await ensureTab(sid, tab, cfg.headers);
    const token = await getSheetsToken(sid);
    if (kind === 'creative') {
      await ensureCreativeHeader(tab, token);
      // 2026-12-17: the form doesn't send ads_reply / reminder / asset_ids / suggested_campaigns — keep them from the previous row
      if (!isNew) {
        const prev = latestById(await readRows(sid, tab).catch(() => [])).find(r => r.id === row.id);
        if (prev) CREATIVE_CARRY_FIELDS.forEach(f => { if (!clean(row[f]) && clean(prev[f])) row[f] = prev[f]; });
      }
    }
    await appendRows(sid, tab, [cfg.headers.map(h => clean(row[h]))], token);

    // A NEW creative emails the ads manager (cc) to say where it runs.
    // Never blocks the save: if the email fails, the row is still saved.
    let email_sent;
    if (kind === 'creative' && isNew && !clean(row.live_date) && !clean(row.campaigns)) {
      try { email_sent = await sendCreativeEmail(row); }
      catch (e) { email_sent = false; console.error('[creative-email] failed for', row.brand, row.id, e.message); }
    }
    return res.status(200).json({ ok: true, id: row.id, saved_at: row.saved_at, ...(email_sent !== undefined ? { email_sent } : {}) });
  } catch (err) {
    console.error('[ppc-collab]', err);
    return res.status(500).json({ error: err.message });
  }
};
