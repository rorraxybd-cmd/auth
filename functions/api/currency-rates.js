/**
 * Cloudflare Pages Function: /api/currency-rates
 * Handles live GET & POST updates for currency exchange rates (vs 1 USD)
 * and country-specific discount percentages in Cloudflare D1.
 */

const DEFAULT_RATES = {
  bd: 120,
  pk: 278,
  in: 84,
  us: 1,
  uk: 0.79,
  ae: 3.67,
  sa: 3.75,
  ca: 1.38,
  au: 1.52,
  eu: 0.92,
  de: 0.92,
  fr: 0.92,
  jp: 152,
  sg: 1.34,
  my: 4.45
};

const DEFAULT_DISCOUNTS = {
  bd: 0,
  pk: 0,
  in: 0,
  us: 0,
  uk: 0,
  ae: 0,
  sa: 0,
  ca: 0,
  au: 0,
  eu: 0,
  de: 0,
  fr: 0,
  jp: 0,
  sg: 0,
  my: 0
};

function corsHeaders() {
  return {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Admin-Key',
    'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0'
  };
}

/**
 * Ensures the D1 table exists even before manual SQL migration is run.
 */
async function ensureCurrencyTable(db) {
  if (!db) return;
  await db.prepare(`
    CREATE TABLE IF NOT EXISTS currency_rates (
      country_code TEXT PRIMARY KEY,
      exchange_rate REAL NOT NULL DEFAULT 1,
      discount_percent REAL NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL DEFAULT 0
    )
  `).run();
}

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: corsHeaders() });
}

export async function onRequestGet(context) {
  const { env } = context;

  try {
    if (!env.DB) {
      return new Response(
        JSON.stringify({
          success: true,
          source: 'fallback',
          rates: DEFAULT_RATES,
          discounts: DEFAULT_DISCOUNTS,
          updated_at: Date.now()
        }),
        { status: 200, headers: corsHeaders() }
      );
    }

    await ensureCurrencyTable(env.DB);

    const { results } = await env.DB.prepare(
      'SELECT country_code, exchange_rate, discount_percent, updated_at FROM currency_rates'
    ).all();

    const rates = { ...DEFAULT_RATES };
    const discounts = { ...DEFAULT_DISCOUNTS };
    let latestUpdate = 0;

    if (Array.isArray(results) && results.length > 0) {
      for (const row of results) {
        const code = String(row.country_code || '').trim().toLowerCase();
        if (!code) continue;
        const rateVal = parseFloat(row.exchange_rate);
        const discVal = parseFloat(row.discount_percent);
        const updVal = Number(row.updated_at || 0);

        if (!isNaN(rateVal) && rateVal > 0) rates[code] = rateVal;
        if (!isNaN(discVal) && discVal >= 0) discounts[code] = discVal;
        if (updVal > latestUpdate) latestUpdate = updVal;
      }
    }

    return new Response(
      JSON.stringify({
        success: true,
        source: 'cloudflare_d1',
        rates,
        discounts,
        updated_at: latestUpdate || Date.now()
      }),
      { status: 200, headers: corsHeaders() }
    );
  } catch (err) {
    return new Response(
      JSON.stringify({
        success: false,
        error: err?.message || 'Failed to load currency rates',
        rates: DEFAULT_RATES,
        discounts: DEFAULT_DISCOUNTS
      }),
      { status: 200, headers: corsHeaders() }
    );
  }
}

export async function onRequestPost(context) {
  const { request, env } = context;

  try {
    const body = await request.json();

    // Optional Admin Key Verification (if ADMIN_SECRET_KEY is set in Cloudflare env)
    if (env.ADMIN_SECRET_KEY) {
      const providedKey =
        request.headers.get('X-Admin-Key') ||
        body?.admin_key ||
        '';
      if (providedKey !== env.ADMIN_SECRET_KEY) {
        return new Response(
          JSON.stringify({ success: false, error: 'Unauthorized admin request' }),
          { status: 401, headers: corsHeaders() }
        );
      }
    }

    const incomingRates = body?.rates && typeof body.rates === 'object' ? body.rates : {};
    const incomingDiscounts = body?.discounts && typeof body.discounts === 'object' ? body.discounts : {};
    const now = Date.now();

    const allCodes = new Set([
      ...Object.keys(DEFAULT_RATES),
      ...Object.keys(incomingRates).map(k => k.toLowerCase()),
      ...Object.keys(incomingDiscounts).map(k => k.toLowerCase())
    ]);

    if (env.DB) {
      await ensureCurrencyTable(env.DB);

      // Load existing rows so partial updates preserve previous values
      const existingMap = {};
      const { results } = await env.DB.prepare(
        'SELECT country_code, exchange_rate, discount_percent FROM currency_rates'
      ).all();

      if (Array.isArray(results)) {
        for (const r of results) {
          existingMap[String(r.country_code).toLowerCase()] = r;
        }
      }

      const statements = [];
      for (const code of allCodes) {
        const cleanCode = String(code).trim().toLowerCase();
        if (!cleanCode) continue;

        const prev = existingMap[cleanCode] || {};
        const rawRate = incomingRates[cleanCode] ?? incomingRates[cleanCode.toUpperCase()];
        const rawDisc = incomingDiscounts[cleanCode] ?? incomingDiscounts[cleanCode.toUpperCase()];

        const finalRate =
          rawRate !== undefined && !isNaN(parseFloat(rawRate)) && parseFloat(rawRate) > 0
            ? parseFloat(rawRate)
            : (parseFloat(prev.exchange_rate) || DEFAULT_RATES[cleanCode] || 1);

        const finalDisc =
          rawDisc !== undefined && !isNaN(parseFloat(rawDisc)) && parseFloat(rawDisc) >= 0
            ? Math.min(95, Math.max(0, parseFloat(rawDisc)))
            : (parseFloat(prev.discount_percent) || DEFAULT_DISCOUNTS[cleanCode] || 0);

        statements.push(
          env.DB.prepare(`
            INSERT INTO currency_rates (country_code, exchange_rate, discount_percent, updated_at)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(country_code) DO UPDATE SET
              exchange_rate = excluded.exchange_rate,
              discount_percent = excluded.discount_percent,
              updated_at = excluded.updated_at
          `).bind(cleanCode, finalRate, finalDisc, now)
        );
      }

      if (statements.length > 0) {
        await env.DB.batch(statements);
      }
    }

    return new Response(
      JSON.stringify({
        success: true,
        message: 'Currency rates and country discounts updated successfully',
        updated_at: now
      }),
      { status: 200, headers: corsHeaders() }
    );
  } catch (err) {
    return new Response(
      JSON.stringify({
        success: false,
        error: err?.message || 'Failed to update currency rates'
      }),
      { status: 500, headers: corsHeaders() }
    );
  }
}
