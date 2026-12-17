/**
 * api/ads-detail-tab.js
 * GET /api/ads-detail-tab?brand=just-bjorn&tab=sb
 *
 * Added 2026-12-17 per Jaclyn — read-only. Returns one brand's rows from a
 * NEW tab of the "Newderm - Amazon Ads Detail Cache" sheet by tab NAME, so
 * the dashboard can use the Sponsored Brands tabs (sb, sbvideo) as soon as
 * the ads detail cron creates them, without anyone looking up gids.
 *
 * Only whitelisted tab types can be read. A tab that doesn't exist yet
 * returns an empty list (exists: false), never another tab's data.
 */
const { readRows } = require('./config/_sheets_client');
// Same sheet the évolis repo's nightly ads detail crons write to (Just Bjorn
// is on the NewDerm ad account, so its tabs are already filled there). This
// repo has no copy of those crons, so the ID is set here: env var if set,
// otherwise the "Newderm - Amazon Ads Detail Cache" sheet (an ID is not a secret).
const SHEET_ADS_DETAIL = process.env.SHEET_ADS_DETAIL || '1IqWkD-bmRktYLmOTBZyW3MWF0Ujo9754eRbHMLpb23c';

const ALLOWED_TABS = new Set(['sb', 'sbvideo', 'sb ads', 'sd creatives', 'targeting']); // + creative results & targeting (2026-12-17)
const MAX_DAYS = 400;

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 's-maxage=900, stale-while-revalidate=3600');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  const brand = String(req.query.brand || '').trim().toLowerCase();
  const tab = String(req.query.tab || '').trim().toLowerCase();
  if (!/^[a-z0-9 _-]{1,60}$/.test(brand)) return res.status(400).json({ error: 'Missing or unexpected brand' });
  if (!ALLOWED_TABS.has(tab)) return res.status(400).json({ error: 'tab must be one of: ' + [...ALLOWED_TABS].join(', ') });

  const cutoff = new Date(Date.now() - MAX_DAYS * 864e5).toISOString().slice(0, 10);
  try {
    let rows;
    try {
      rows = await readRows(SHEET_ADS_DETAIL, `${brand} ${tab}`);
    } catch (err) {
      // Most likely the tab hasn't been created yet (no data for this brand).
      return res.status(200).json({ ok: true, brand, tab, exists: false, rows: [], note: err.message });
    }
    rows = (rows || []).filter(r => String(r.date || '') >= cutoff);
    return res.status(200).json({ ok: true, brand, tab, exists: true, rows });
  } catch (err) {
    console.error('[ads-detail-tab]', err);
    return res.status(500).json({ error: err.message });
  }
};
