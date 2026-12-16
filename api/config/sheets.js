/**
 * api/config/sheets.js
 * Google Sheet IDs for each data type.
 * Add new sheet IDs here as env vars — never hardcode them.
 *
 * ── Env var → sheet mapping ──────────────────────────────────────────────────
 * SHEET_ORDERS                    sync-orders (rolling 90-day cache, per-brand tabs)
 * SHEET_ORDERS_HISTORICAL         historical orders cache (YOY comparisons)
 * SHEET_PRODUCTS                  master SKU/ASIN sheet (Vine tab lives here)
 * SHEET_ADVERTISING               advertising cache (ad summary + ad orders tabs)
 * SHEET_SUBSCRIPTIONS             subscribe & save sync
 * SHEET_REVENUE                   revenue history (monthly totals by brand)
 * SHEET_RETURNS                   FBA customer returns (sync-returns-request/process)
 * SHEET_AD_ORDERS                 ad orders cache (ASIN-level ad performance)
 * SHEET_LISTING_AUDIT             listing audit results (per-brand tabs)
 * SHEET_KEYWORD_STRATEGY          keyword strategy per brand
 * SHEET_INSIGHTS                  brand insights / monthly takeaways
 * SHEET_UPLOADS                   file uploads tracking (Evolis GID etc)
 * SHEET_BUSINESS_REPORT           Sales & Traffic business report (sessions/units by brand, monthly)
 * SHEET_SEARCH_QUERY_PERFORMANCE  Brand Analytics Search Query Performance (full monthly report, per-brand tabs, sync-sqp-request/process)
 * SHEET_MASTER_SKU_LIST           Master SKU/ASIN list across all brands (Product Short Name tab) — used for SKU-prefix brand matching in sync-sqp-request.js. Also has an "Events" tab (Event Name/start_date/end_date) used by sync-event-orders-request.js.
 * SHEET_KEYWORD_TRACKER            Organic keyword rank tracking, per-brand tabs — used by run-analysis.js
 * SHEET_CONSIGNMENT_INVENTORY      Consignment inventory from ShipStation V2, per-brand tabs (MiGuard, Prohibition so far) — sync-consignment-inventory.js
 * SHEET_FULFILLMENT_DAILY_SHIPMENTS Daily shipped-order counts (chart) + _kpis tab (shipped 30d, avg cost 7d, avg processing time 7d) — sync-fulfillment-daily-shipments.js, sync-fulfillment-kpis.js
 * SHEET_FULFILLMENT_STATES          Orders-by-state snapshot for the Fulfillment page's US map + table — sync-fulfillment-states.js
 * SHEET_CUSTOMER_SERVICE            Reviews Requested (H10 Follow Up, automated) + Compliance Cases (manual), one tab per brand — upload-h10-reviews.js writes reviews_requested/year/month only
 * SHEET_PRODUCT_INVENTORY            Dated daily product+inventory snapshots, per-brand tabs (date, sku, asin, quantities, plus full listing copy) — used by run-listing-audit.js and sync-newderm-inventory-reconciliation.js. Confirmed 2026-07-22 this is the correct existing sheet, not a new one.
 * SHEET_NEWDERM_INVENTORY            Regular (non-consignment) inventory reconciliation report — marketplace vs Cin7 Core by location, one tab per brand, pre-built 2-row merged headers (data starts row 3) — sync-newderm-inventory-reconciliation.js
 * SHEET_WALMART_RETURNS              Walmart return orders (dedicated Returns API, GET /v3/returns — separate from the regular orders sync), one tab per brand — sync-walmart-returns.js
 * SHEET_REPORT_INSIGHTS               Editable report content for the internal dashboard (Executive Summary, Key Insights, Opportunity cards, per-event summaries) + approval status, one {brand}/{brand}_events tab pair per brand — write-report-insights.js. NOT the same sheet as SHEET_INSIGHTS above (that's an older, unrelated "brand insights / monthly takeaways" sheet).
 * SHEET_AMAZON_REVIEWS              Amazon reviews (one tab per brand) — read by run-voc-themes.js
 * SHEET_VOC_THEMES                 Voice-of-customer themes per product (one tab per brand, created on first run) — written by run-voc-themes.js, read by the external Inventory page
 * SHEET_AD_SEARCH_TERMS                Real per-keyword search-term ad performance (search_term, keyword, clicks, cost, purchases, sales), one tab per brand — sync-ad-search-terms-process.js. ADDED 2026-08-21 — run-analysis.js's PPC section was reading sheets.advertising (a monthly campaign-level aggregate with no search_term/keyword columns at all) for per-term data; this is the actual sheet that has it. NOT the same sheet as SHEET_ADVERTISING above.
 */

module.exports = {
  orders:                 process.env.SHEET_ORDERS,
  ordersHistorical:       process.env.SHEET_ORDERS_HISTORICAL,
  products:               process.env.SHEET_PRODUCTS,
  advertising:            process.env.SHEET_ADVERTISING,
  subscriptions:          process.env.SHEET_SUBSCRIPTIONS,
  revenue:                process.env.SHEET_REVENUE,
  returns:                process.env.SHEET_RETURNS,
  adOrders:               process.env.SHEET_AD_ORDERS,
  listingAudit:           process.env.SHEET_LISTING_AUDIT,
  keywordStrategy:        process.env.SHEET_KEYWORD_STRATEGY,
  insights:               process.env.SHEET_INSIGHTS,
  reportInsights:         process.env.SHEET_REPORT_INSIGHTS,
  uploads:                process.env.SHEET_UPLOADS,
  businessReport:         process.env.SHEET_BUSINESS_REPORT,
  searchQueryPerformance: process.env.SHEET_SEARCH_QUERY_PERFORMANCE,
  masterSkuList:          process.env.SHEET_MASTER_SKU_LIST,
  keywordTracker:         process.env.SHEET_KEYWORD_TRACKER,
  consignmentInventory:   process.env.SHEET_CONSIGNMENT_INVENTORY,
  fulfillmentDailyShipments: process.env.SHEET_FULFILLMENT_DAILY_SHIPMENTS,
  fulfillmentStates:         process.env.SHEET_FULFILLMENT_STATES,
  customerService:           process.env.SHEET_CUSTOMER_SERVICE,
  productInventory:          process.env.SHEET_PRODUCT_INVENTORY,
  newdermInventory:          process.env.SHEET_NEWDERM_INVENTORY,
  walmartReturns:            process.env.SHEET_WALMART_RETURNS,
  adSearchTerms:             process.env.SHEET_AD_SEARCH_TERMS,
  amazonReviews:             process.env.SHEET_AMAZON_REVIEWS,
  vocThemes:                 process.env.SHEET_VOC_THEMES,
};
