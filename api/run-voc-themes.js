/**
 * api/run-voc-themes.js
 * GET/POST /api/run-voc-themes
 *
 * Cloud Cafe version (2026-12-16), adapted from Skinside Seoul's run-voc-themes.js.
 * Reads Cloud Cafe's Amazon reviews (SHEET_AMAZON_REVIEWS, tab "cloud-cafe"), groups them
 * by PRODUCT, and asks Claude to identify the recurring THEMES per product — what customers
 * keep bringing up, positive or negative. Results are appended to the "cloud-cafe" tab of
 * SHEET_VOC_THEMES (created on the first run), which the external Inventory page's
 * "Review Themes" card reads. Fired from the dashboard's Insights > Insights Log >
 * "Run VOC Themes" button (POST), or by a scheduled GET carrying CRON_SECRET.
 *
 * DIFFERENCES FROM SKINSIDE'S VERSION
 *  - One brand only (cloud-cafe); the Skinside / PB & Jay product maps are gone.
 *  - NO hard-coded SKU -> product map. Reviews are grouped by base SKU and each group is
 *    named after the product_name on its review rows (first row in sheet order). The
 *    dashboard names its product tabs the same way, so the theme lookup key is identical
 *    on both sides and there is nothing to keep in sync by hand when a product is added.
 *  - Everything else (top-5 cap enforced in code, "resolved" theme logic, recent-vs-older
 *    split, 730-day window) is unchanged.
 *
 * The sheet column that holds the product name is still called "category" (schema
 * continuity with Skinside's VOC Themes tab) — its VALUES are product names.
 *
 * Requires (Vercel env vars, already how every other sheet here is configured):
 *   SHEET_AMAZON_REVIEWS, SHEET_VOC_THEMES, ANTHROPIC_API_KEY, and CRON_SECRET (GET only).
 */

const { readRows, ensureTab, appendRows } = require('./config/_sheets_client');
const sheets = require('./config/sheets');
const brands = require('./config/brands');

const AMAZON_REVIEWS_SHEET_ID = sheets.amazonReviews || process.env.SHEET_AMAZON_REVIEWS;
const VOC_THEMES_SHEET_ID = sheets.vocThemes || process.env.SHEET_VOC_THEMES;

const VOC_THEMES_HEADERS = ['date', 'category', 'themes_json', 'review_count', 'uploaded_at'];

// Some review dates in the sheet can be spreadsheet serial numbers ("46231" = 2026-07-27).
// Date.parse reads those as the year 46231 — always "recent" — so serials are converted first.
function reviewTime(r) {
  const v = String((r && r.date) || '').trim();
  if (/^\d{5}(\.\d+)?$/.test(v)) return Date.UTC(1899, 11, 30) + parseFloat(v) * 86400000;
  return Date.parse(v);
}
function reviewDateForPrompt(r) {
  const v = String((r && r.date) || '').trim();
  return /^\d{5}(\.\d+)?$/.test(v) ? new Date(reviewTime(r)).toISOString().slice(0, 10) : r.date;
}

// Hard cap on themes returned per product.
const MAX_THEMES_PER_PRODUCT = 5;
// How far back counts as "recent enough to reflect current reality" for judging whether an
// older theme is still active.
const RECENT_WINDOW_DAYS = 730;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET' && req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  // Cron auth — GET requests (Vercel's scheduled-function trigger) must carry the shared
  // secret. POST is left open for the dashboard button, same as this project's other crons.
  if (req.method === 'GET') {
    const authHeader = req.headers.authorization || '';
    if (!process.env.CRON_SECRET) {
      return res.status(500).json({ error: 'CRON_SECRET not configured' });
    }
    if (authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
  }

  const brandId = (req.body && req.body.brand) || req.query.brand || 'cloud-cafe';
  const brand = brands.find(b => b.id === brandId && b.active);
  if (!brand) return res.status(400).json({ error: `Brand '${brandId}' not found or not active` });

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return res.status(500).json({ error: 'ANTHROPIC_API_KEY not configured' });

  if (!AMAZON_REVIEWS_SHEET_ID) {
    return res.status(500).json({ error: 'SHEET_AMAZON_REVIEWS not configured (sheets.amazonReviews / env var).' });
  }
  if (!VOC_THEMES_SHEET_ID) {
    return res.status(500).json({ error: 'SHEET_VOC_THEMES not configured (sheets.vocThemes / env var).' });
  }

  try {
    const t0 = Date.now();
    const results = await runVocThemesForBrand(brand, apiKey);
    console.log(`[run-voc-themes] ${brand.id} — done in ${Date.now() - t0}ms, ${results.length} products processed`);
    return res.status(200).json({ ok: true, categories: results.map(r => r.product) });
  } catch (err) {
    console.error(`[run-voc-themes] ${brand.id} failed:`, err.message);
    const status = err.status || 500;
    return res.status(status).json({ error: err.message });
  }
};

// ── Deterministic grouping/date logic — compute in code, Claude only writes prose against
// real review text. ───────────────────────────────────────────────────────────────────────

// Same normalization the dashboard uses (strip trailing "-SF", uppercase, trim).
function baseSku(s) {
  return (s || '').trim().toUpperCase().replace(/-SF$/i, '');
}

// Groups by base SKU; the group's name is the product_name of its first review row (sheet
// order) — exactly how the dashboard's external Inventory page labels each product tab, which
// is also the key it looks themes up by.
function groupByProduct(reviews) {
  const bySku = new Map();
  reviews.forEach(r => {
    const sku = baseSku(r.sku) || (r.asin || '').trim() || 'UNKNOWN';
    if (!bySku.has(sku)) bySku.set(sku, { product: (r.product_name || '').trim() || sku, reviews: [] });
    bySku.get(sku).reviews.push(r);
  });
  // Two SKUs can share one product_name — merge them so there is one theme row per name.
  const byProduct = new Map();
  bySku.forEach(({ product, reviews: rs }) => {
    if (!byProduct.has(product)) byProduct.set(product, []);
    byProduct.get(product).push(...rs);
  });
  return byProduct;
}

function splitRecentVsOlder(productReviews) {
  const cutoff = Date.now() - RECENT_WINDOW_DAYS * MS_PER_DAY;
  const recent = [], older = [];
  productReviews.forEach(r => {
    const t = reviewTime(r);
    if (!isNaN(t) && t >= cutoff) recent.push(r);
    else older.push(r);
  });
  return { recent, older };
}

// This product's theme list from the LAST run only (an old theme already marked resolved once
// shouldn't be re-litigated every run; if it recurs it is re-flagged from the recent evidence).
function getPreviousThemesForProduct(themeHistoryRows, product) {
  const rowsForProduct = themeHistoryRows
    .filter(r => (r.category || '') === product) // sheet column is named "category"; values are product names
    .sort((a, b) => (a.date || '').localeCompare(b.date || ''));
  if (!rowsForProduct.length) return null;
  const last = rowsForProduct[rowsForProduct.length - 1];
  try {
    return JSON.parse(last.themes_json || '[]');
  } catch (e) {
    console.warn(`[run-voc-themes] ${product} — could not parse previous themes_json, treating as no prior history:`, e.message);
    return null;
  }
}

function trimReviewForPrompt(r) {
  // Only what Claude needs — keeps the prompt small and avoids sending reviewer names.
  return {
    date: reviewDateForPrompt(r),
    rating: r.star_rating,
    title: (r.review_title || '').slice(0, 200),
    text: (r.review_text || '').slice(0, 600),
  };
}

// Enforces MAX_THEMES_PER_PRODUCT in code, not just in the prompt: "new"/"active" themes rank
// ahead of "resolved" ones, then by supporting_review_count descending, sliced to the cap.
function enforceThemeCap(themes) {
  if (!Array.isArray(themes)) return [];
  const rank = t => (t && t.status === 'resolved') ? 1 : 0;
  const sorted = themes.slice().sort((a, b) => {
    const rankDiff = rank(a) - rank(b);
    if (rankDiff !== 0) return rankDiff;
    return (Number(b && b.supporting_review_count) || 0) - (Number(a && a.supporting_review_count) || 0);
  });
  return sorted.slice(0, MAX_THEMES_PER_PRODUCT);
}

async function runVocThemesForBrand(brand, apiKey) {
  const [reviewRows, themeHistoryRows] = await Promise.all([
    readRows(AMAZON_REVIEWS_SHEET_ID, brand.tabName).catch(() => []),
    readRows(VOC_THEMES_SHEET_ID, brand.tabName).catch(() => []),
  ]);
  console.log(`[run-voc-themes] ${brand.id} — reviewRows:${reviewRows.length} themeHistoryRows:${themeHistoryRows.length}`);

  const byProduct = groupByProduct(reviewRows);
  const today = new Date().toISOString().slice(0, 10);
  const results = [];

  // Sequential, not Promise.all — several long Claude generations in parallel would stack
  // against the function's time budget at once; sequential fails one product at a time.
  for (const [product, productReviews] of byProduct.entries()) {
    const { recent, older } = splitRecentVsOlder(productReviews);
    const previousThemes = getPreviousThemesForProduct(themeHistoryRows, product);

    if (!recent.length) {
      console.log(`[run-voc-themes] ${brand.id}/${product} — no reviews in the last ${RECENT_WINDOW_DAYS} days, skipping.`);
      continue;
    }

    const rawThemes = await extractThemesForProduct({
      brand, product, recentReviews: recent, olderReviewCount: older.length, previousThemes, apiKey,
    });
    const themes = enforceThemeCap(rawThemes);
    if (rawThemes.length > MAX_THEMES_PER_PRODUCT) {
      console.log(`[run-voc-themes] ${brand.id}/${product} — Claude returned ${rawThemes.length} themes, capped to top ${MAX_THEMES_PER_PRODUCT} in code.`);
    }

    const row = [today, product, JSON.stringify(themes), String(productReviews.length), new Date().toISOString()];
    const token = await ensureTab(VOC_THEMES_SHEET_ID, brand.tabName, VOC_THEMES_HEADERS);
    await appendRows(VOC_THEMES_SHEET_ID, brand.tabName, [row], token);
    console.log(`[run-voc-themes] ${brand.id}/${product} — wrote ${themes.length} themes (${recent.length} recent reviews, ${older.length} older).`);
    results.push({ product, themes });
  }

  return results;
}

async function extractThemesForProduct({ brand, product, recentReviews, olderReviewCount, previousThemes, apiKey }) {
  const recentTrimmed = recentReviews.map(trimReviewForPrompt);

  const previousThemesSection = previousThemes && previousThemes.length
    ? `PREVIOUSLY IDENTIFIED THEMES FOR THIS PRODUCT (from the last run):\n${JSON.stringify(previousThemes)}\n\nFor each of these, decide based ONLY on the recent reviews below whether it's still "active" (recent reviews still support it) or "resolved" (recent reviews no longer show this issue, even though it was real before — likely because of a packaging, formula, or pricing change). Do not resolve a theme just because a run happened; only resolve it if the recent evidence genuinely doesn't support it anymore.`
    : `No prior theme history exists for this product yet — this is the first run.`;

  const systemPrompt = `You are analyzing real Amazon customer reviews for ${brand.displayName || brand.id}, product "${product}". Identify recurring THEMES — specific, concrete things multiple customers bring up, not generic restatements of the star rating. A theme needs real supporting evidence from the reviews you're given; never invent one.

Return ONLY a JSON array of AT MOST ${MAX_THEMES_PER_PRODUCT} themes — the ${MAX_THEMES_PER_PRODUCT} MOST SIGNIFICANT ones, not every theme you can find. If more than ${MAX_THEMES_PER_PRODUCT} real recurring themes exist, keep only the top ${MAX_THEMES_PER_PRODUCT}, ranked by how many reviews support them (supporting_review_count) and by how much it matters to the brand — prioritize a real current issue or a strong differentiator over a minor or single-review mention. Do not pad the list to reach ${MAX_THEMES_PER_PRODUCT}; return fewer than ${MAX_THEMES_PER_PRODUCT} if that's all the real evidence supports. No prose outside the JSON array. Each theme object:
{
  "theme": "short, specific label (e.g. 'Flavor is sweeter than expected', 'Mixes smoothly without clumps')",
  "status": "active" | "resolved" | "new",
  "sentiment": "positive" | "negative" | "mixed",
  "supporting_review_count": <number of the RECENT reviews that support this theme>,
  "example_quote": "<one short real quote, under 25 words, from an actual review below — never paraphrase this into something no review said>",
  "most_recent_review_date": "<the date (YYYY-MM-DD) of whichever supporting review is most recent — copy this exactly from that review's date, never estimate or guess>",
  "note": "<1 sentence: what this means for the brand, e.g. 'worth calling this out more in product copy' — only if genuinely useful, otherwise empty string>"
}

Rules:
- "resolved" only applies to a theme carried over from PREVIOUSLY IDENTIFIED THEMES below that the recent reviews no longer support.
- "new" is for a real theme with no match in the previous list. This only means newly IDENTIFIED by this tracking process — it does NOT mean the underlying reviews are themselves recent. most_recent_review_date is what actually shows how current the evidence is, since "new" alone can be misleading on an early run against reviews that have existed for a while.
- "active" is for a theme (whether carried over or newly spotted) that the recent reviews currently support.
- Do not fabricate a quote or a date — every example_quote and every most_recent_review_date must come directly from one of the reviews you're given.
- Skip anything that only one review mentions unless it's a safety/quality concern worth flagging regardless of volume.
- NEVER create a theme about a damaged box, damaged/crushed packaging in shipping, a leaking or broken item on arrival, or anything else describing shipping/transit damage. This is a fulfillment (FBA) issue, not a product theme, and doesn't belong here even if several reviews mention it. A review can still support an unrelated real product theme even if it also happens to mention shipping damage — just don't let the damage itself become or support a theme.`;

  const userPrompt = `${previousThemesSection}

RECENT REVIEWS (last ${RECENT_WINDOW_DAYS} days, ${recentReviews.length} total — this is the evidence to judge both new and carried-over themes against):
${JSON.stringify(recentTrimmed)}

(${olderReviewCount} additional older reviews exist for this product but are intentionally excluded from judging current themes — only used historically to originally identify carried-over themes.)`;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 250000); // 250s client-side abort, same as run-analysis.js

  let claudeRes;
  try {
    claudeRes = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
      signal: controller.signal,
      body: JSON.stringify({
        model: 'claude-sonnet-4-6',
        max_tokens: 4000,
        system: systemPrompt,
        messages: [{ role: 'user', content: userPrompt }],
      }),
    });
  } catch (fetchErr) {
    clearTimeout(timeoutId);
    if (fetchErr.name === 'AbortError') {
      console.error(`[run-voc-themes] ${product} — Claude call aborted after 250s. Returning empty theme list for this product rather than failing the whole run.`);
      return [];
    }
    throw fetchErr;
  }
  clearTimeout(timeoutId);

  if (!claudeRes.ok) {
    const errText = await claudeRes.text();
    console.error(`[run-voc-themes] ${product} — Claude API error ${claudeRes.status}: ${errText.slice(0, 300)}`);
    return []; // one product's failure shouldn't take down every other product's run
  }

  const data = await claudeRes.json();
  const text = (data.content || []).map(b => b.text || '').join('');
  try {
    const cleaned = text.replace(/^```json\s*|```\s*$/g, '').trim();
    const parsed = JSON.parse(cleaned);
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    console.error(`[run-voc-themes] ${product} — could not parse Claude's response as JSON:`, e.message, '— raw response:', text.slice(0, 500));
    return [];
  }
}
