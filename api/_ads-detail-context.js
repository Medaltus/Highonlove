/**
 * api/_ads-detail-context.js
 * ADDED 2026-12-18 per Jaclyn — feeds run-ppc-strategy-analysis.js the newer
 * Amazon Ads reports from the "Newderm - Amazon Ads Detail Cache" sheet
 * (written by the évolis crons sync-ads-detail-*, sync-ads-results-*,
 * sync-ad-creatives). Everything is summed over the last WINDOW_DAYS.
 *
 * Per product (keyed by ASIN), added to each SKU snapshot as `ad_detail`:
 *   sp / sd           clicks, spend, orders, sales, own_orders (orders of
 *                     this same product), ad_cvr_pct, acos_pct
 *                     ("<brand> asin" tab, by advertised ASIN)
 *   sb                Sponsored Brands orders / units / sales of this product
 *                     ("<brand> sb purchased", by product bought)
 *   bought_other_after_this_ad   units of OTHER products bought after this
 *                     product's Sponsored Products ad, plus the top one
 *   bought_this_after_other_ad   units of THIS product bought after another
 *                     product's ad ("<brand> purchased")
 *   display_creatives Sponsored Display creatives running for this product
 *                     (joined by ad group): name, spend, orders, ctr_pct
 * Brand-wide, added to each snapshot as `account_ads` (same for every SKU, so
 * the dashboard's number check accepts its figures):
 *   placements        Top of search / Rest of search / Product pages: share
 *                     of spend, conversion, ACoS ("<brand> placement")
 *   top_targets       Sponsored Brands + Display targets with the most spend
 *                     ("<brand> targeting")
 *   top_brand_ads     Sponsored Brands ads with the most spend ("<brand> sb ads")
 *
 * Reads with the service account first; if that account can't open the sheet,
 * falls back to the sheet's public CSV link. Any tab that can't be read just
 * leaves its part out — the analysis still runs.
 */

const { readRows } = require('./config/_sheets_client');

const ADS_DETAIL_SHEET_ID = '1IqWkD-bmRktYLmOTBZyW3MWF0Ujo9754eRbHMLpb23c';
const WINDOW_DAYS = 30;
const TABS = ['asin', 'purchased', 'sb purchased', 'placement', 'targeting', 'sd creatives', 'sb ads'];

const num = v => { const n = parseFloat(String(v == null ? '' : v).replace(/[$,%\s]/g, '')); return isNaN(n) ? 0 : n; };
const r1 = v => Math.round(v * 10) / 10;
const r2 = v => Math.round(v * 100) / 100;
const pct = (a, b) => (b ? r1(a / b * 100) : null);

function parseCsv(text) {
  const rows = []; let row = [], cur = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cur); rows.push(row); row = []; cur = ''; }
    else cur += c;
  }
  if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
  return rows;
}

async function readTab(tabName) {
  try {
    const rows = await readRows(ADS_DETAIL_SHEET_ID, tabName);
    if (rows && rows.length) return rows;
  } catch (_) { /* fall through to the public link */ }
  try {
    const url = `https://docs.google.com/spreadsheets/d/${ADS_DETAIL_SHEET_ID}/gviz/tq?tqx=out:csv&headers=1&sheet=${encodeURIComponent(tabName)}`;
    const res = await fetch(url);
    if (!res.ok) return [];
    const grid = parseCsv(await res.text());
    const head = (grid[0] || []).map(h => h.trim());
    if (head[0] !== 'date') return []; // tab missing → gviz returns another tab
    return grid.slice(1).map(c => Object.fromEntries(head.map((h, i) => [h, c[i] || ''])));
  } catch (_) { return []; }
}

async function loadAdsDetail(brandTab) {
  const out = {};
  await Promise.all(TABS.map(async t => { out[t] = await readTab(`${brandTab} ${t}`); }));
  return out;
}

function buildAdsDetailContext(data) {
  const cutoff = new Date(Date.now() - WINDOW_DAYS * 86400000).toISOString().slice(0, 10);
  const inWin = r => String(r.date || '').slice(0, 10) >= cutoff;
  const U = s => String(s || '').trim().toUpperCase();
  const byAsin = {};
  const get = a => (byAsin[a] = byAsin[a] || {
    sp: { clicks: 0, spend: 0, orders: 0, sales: 0, own_orders: 0 },
    sd: { clicks: 0, spend: 0, orders: 0, sales: 0, own_orders: 0 },
    sb: { orders: 0, units: 0, sales: 0 },
    bought_other_after_this_ad: { units: 0, top: {} },
    bought_this_after_other_ad: { units: 0 },
    display_creatives: {},
  });

  // Sponsored Display ad group → creative names (to tie creatives to products)
  const sdGroupCreative = {};
  (data['sd creatives'] || []).filter(inWin).forEach(r => {
    const g = sdGroupCreative[r.ad_group_name] = sdGroupCreative[r.ad_group_name] || { name: r.creative_names || r.headline || r.ad_group_name, spend: 0, orders: 0, clicks: 0, impressions: 0 };
    g.spend += num(r.spend); g.orders += num(r.orders); g.clicks += num(r.clicks); g.impressions += num(r.impressions);
  });

  (data.asin || []).filter(inWin).forEach(r => {
    const a = U(r.asin); if (!a) return;
    const t = String(r.ad_type).toLowerCase() === 'sd' ? 'sd' : 'sp';
    const g = get(a)[t];
    g.clicks += num(r.clicks); g.spend += num(r.spend); g.orders += num(r.orders); g.sales += num(r.sales); g.own_orders += num(r.same_sku_orders);
    if (t === 'sd' && sdGroupCreative[r.ad_group_name]) get(a).display_creatives[r.ad_group_name] = sdGroupCreative[r.ad_group_name];
  });
  (data.purchased || []).filter(inWin).forEach(r => {
    const adv = U(r.advertised_asin), buy = U(r.purchased_asin), units = num(r.units);
    if (!adv || !buy || adv === buy || !units) return;
    const o = get(adv).bought_other_after_this_ad; o.units += units; o.top[buy] = (o.top[buy] || 0) + units;
    get(buy).bought_this_after_other_ad.units += units;
  });
  (data['sb purchased'] || []).filter(inWin).forEach(r => {
    const a = U(r.purchased_asin); if (!a) return;
    const g = get(a).sb; g.orders += num(r.orders); g.units += num(r.units); g.sales += num(r.sales);
  });

  const perAsin = {};
  Object.entries(byAsin).forEach(([a, g]) => {
    const fin = s => (s.clicks || s.spend ? { clicks: Math.round(s.clicks), spend: r2(s.spend), orders: Math.round(s.orders), sales: r2(s.sales), own_orders: Math.round(s.own_orders), ad_cvr_pct: pct(s.orders, s.clicks), acos_pct: pct(s.spend, s.sales) } : null);
    const topOther = Object.entries(g.bought_other_after_this_ad.top).sort((x, y) => y[1] - x[1])[0];
    const d = {
      sp: fin(g.sp), sd: fin(g.sd),
      sb: g.sb.orders || g.sb.units ? { orders: Math.round(g.sb.orders), units: Math.round(g.sb.units), sales: r2(g.sb.sales) } : null,
      bought_other_after_this_ad: g.bought_other_after_this_ad.units ? { units: Math.round(g.bought_other_after_this_ad.units), top_asin: topOther ? topOther[0] : '', top_units: topOther ? Math.round(topOther[1]) : 0 } : null,
      bought_this_after_other_ad: g.bought_this_after_other_ad.units ? { units: Math.round(g.bought_this_after_other_ad.units) } : null,
      display_creatives: Object.values(g.display_creatives).sort((x, y) => y.spend - x.spend).slice(0, 3)
        .map(c => ({ name: String(c.name).slice(0, 80), spend: r2(c.spend), orders: Math.round(c.orders), ctr_pct: pct(c.clicks, c.impressions) })),
    };
    Object.keys(d).forEach(k => { if (d[k] == null || (Array.isArray(d[k]) && !d[k].length)) delete d[k]; });
    if (Object.keys(d).length) perAsin[a] = d;
  });

  // Brand-wide context
  const pl = {}; let plSpend = 0;
  (data.placement || []).filter(inWin).forEach(r => {
    const g = pl[r.placement] = pl[r.placement] || { spend: 0, clicks: 0, orders: 0, sales: 0 };
    g.spend += num(r.spend); g.clicks += num(r.clicks); g.orders += num(r.orders); g.sales += num(r.sales); plSpend += num(r.spend);
  });
  const placements = Object.entries(pl).filter(([n, g]) => n && g.spend > 0).sort((x, y) => y[1].spend - x[1].spend)
    .map(([n, g]) => ({ placement: n, spend_share_pct: pct(g.spend, plSpend), cvr_pct: pct(g.orders, g.clicks), acos_pct: pct(g.spend, g.sales) }));
  const tg = {};
  (data.targeting || []).filter(inWin).forEach(r => {
    const k = `${r.ad_type}|${r.targeting}`;
    const g = tg[k] = tg[k] || { ad_type: String(r.ad_type).toUpperCase(), target: String(r.targeting || '').slice(0, 80), spend: 0, orders: 0, sales: 0, clicks: 0 };
    g.spend += num(r.spend); g.orders += num(r.orders); g.sales += num(r.sales); g.clicks += num(r.clicks);
  });
  const top_targets = Object.values(tg).filter(g => g.spend > 0).sort((x, y) => y.spend - x.spend).slice(0, 5)
    .map(g => ({ ad_type: g.ad_type, target: g.target, spend: r2(g.spend), orders: Math.round(g.orders), acos_pct: pct(g.spend, g.sales) }));
  const ba = {};
  (data['sb ads'] || []).filter(inWin).forEach(r => {
    const g = ba[r.ad_id || r.ad_name] = ba[r.ad_id || r.ad_name] || { ad: String(r.ad_name || r.creative_names || '').slice(0, 80), type: r.creative_type || '', spend: 0, orders: 0, sales: 0, video_complete_views: 0 };
    g.spend += num(r.spend); g.orders += num(r.orders); g.sales += num(r.sales); g.video_complete_views += num(r.video_complete_views);
  });
  const top_brand_ads = Object.values(ba).filter(g => g.spend > 0).sort((x, y) => y.spend - x.spend).slice(0, 3)
    .map(g => ({ ad: g.ad, type: g.type, spend: r2(g.spend), orders: Math.round(g.orders), acos_pct: pct(g.spend, g.sales), video_complete_views: Math.round(g.video_complete_views) }));
  const account = {};
  if (placements.length) account.placements = placements;
  if (top_targets.length) account.top_targets = top_targets;
  if (top_brand_ads.length) account.top_brand_ads = top_brand_ads;

  return { perAsin, account, windowDays: WINDOW_DAYS };
}

module.exports = { loadAdsDetail, buildAdsDetailContext };
