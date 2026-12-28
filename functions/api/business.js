const ALLOWED_STATUSES = new Set(["pending", "contacted", "approved", "rejected"]);

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
  "Content-Type": "application/json"
};

function getDb(env) {
  if (!env || !env.retail) {
    return null;
  }
  return env.retail;
}

async function ensureBusinessTable(db) {
  await db
    .prepare(`
      CREATE TABLE IF NOT EXISTS business (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        serviceSector TEXT NOT NULL DEFAULT 'Enterprise Core Suite',
        serviceCode TEXT NOT NULL DEFAULT 'SYS_00_ENTERPRISE_CORE',
        pricingMode TEXT NOT NULL DEFAULT 'custom_quote',
        selectedCurrency TEXT NOT NULL DEFAULT 'BDT',
        monthlyPriceBDT REAL NOT NULL DEFAULT 0,
        monthlyPriceUSD REAL NOT NULL DEFAULT 0,
        affiliateCommissionRate REAL NOT NULL DEFAULT 15,
        fullName TEXT NOT NULL,
        email TEXT NOT NULL,
        whatsapp TEXT NOT NULL,
        dialCode TEXT DEFAULT '',
        budget REAL NOT NULL,
        budgetCurrency TEXT NOT NULL DEFAULT 'BDT',
        projectDetails TEXT NOT NULL,
        country TEXT DEFAULT 'Bangladesh',
        countryCode TEXT DEFAULT 'bd',
        ipAddress TEXT DEFAULT '',
        affiliate_ref TEXT DEFAULT 'Direct/None',
        status TEXT DEFAULT 'pending',
        createdAt DATETIME DEFAULT CURRENT_TIMESTAMP
      )
    `)
    .run();
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || "").trim());
}

export async function onRequestPost(context) {
  try {
    const { request, env } = context;
    const db = getDb(env);

    if (!db) {
      return new Response(
        JSON.stringify({
          success: false,
          error: "D1 Database binding 'retail' not found in Cloudflare Pages settings."
        }),
        { status: 500, headers: corsHeaders }
      );
    }

    await ensureBusinessTable(db);

    const data = await request.json().catch(() => null);
    if (!data || typeof data !== "object") {
      return new Response(
        JSON.stringify({ success: false, error: "Invalid JSON payload." }),
        { status: 400, headers: corsHeaders }
      );
    }

    const fullName = String(data.fullName || "").trim();
    const email = String(data.email || "").trim();
    const whatsapp = String(data.whatsapp || "").trim();
    const projectDetails = String(data.projectDetails || "").trim();
    const budget = Number(data.budget);

    if (!fullName || !isValidEmail(email) || !whatsapp || !projectDetails || !Number.isFinite(budget) || budget <= 0) {
      return new Response(
        JSON.stringify({
          success: false,
          error: "Missing or invalid required fields."
        }),
        { status: 400, headers: corsHeaders }
      );
    }

    const selectedCurrency =
      String(data.selectedCurrency || data.budgetCurrency || "BDT").trim().toUpperCase() === "USD"
        ? "USD"
        : "BDT";

    const budgetCurrency =
      String(data.budgetCurrency || selectedCurrency).trim().toUpperCase() === "USD"
        ? "USD"
        : "BDT";

    const clientIp =
      String(data.ipAddress || "").trim() ||
      request.headers.get("CF-Connecting-IP") ||
      request.headers.get("X-Forwarded-For") ||
      "Unknown";

    const affiliateRef = String(data.affiliateRef || data.affiliate_ref || "Direct/None").trim();

    const query = `
      INSERT INTO business (
        serviceSector,
        serviceCode,
        pricingMode,
        selectedCurrency,
        monthlyPriceBDT,
        monthlyPriceUSD,
        affiliateCommissionRate,
        fullName,
        email,
        whatsapp,
        dialCode,
        budget,
        budgetCurrency,
        projectDetails,
        country,
        countryCode,
        ipAddress,
        affiliate_ref,
        status
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')
    `;

    const result = await db
      .prepare(query)
      .bind(
        String(data.serviceSector || "Enterprise Core Suite").trim(),
        String(data.serviceCode || "SYS_00_ENTERPRISE_CORE").trim(),
        String(data.pricingMode || "custom_quote").trim(),
        selectedCurrency,
        Number(data.monthlyPriceBDT) || 0,
        Number(data.monthlyPriceUSD) || 0,
        Number(data.affiliateCommissionRate) || 15,
        fullName,
        email,
        whatsapp,
        String(data.dialCode || "").trim(),
        budget,
        budgetCurrency,
        projectDetails,
        String(data.country || "Bangladesh").trim(),
        String(data.countryCode || "bd").trim().toLowerCase(),
        clientIp,
        affiliateRef
      )
      .run();

    return new Response(
      JSON.stringify({
        success: true,
        id: result?.meta?.last_row_id ?? null,
        table: "business",
        message: "Submitted successfully to Cloudflare!"
      }),
      { status: 201, headers: corsHeaders }
    );
  } catch (err) {
    return new Response(
      JSON.stringify({
        success: false,
        error: err?.message || "Database insert error."
      }),
      { status: 500, headers: corsHeaders }
    );
  }
}

export async function onRequestGet(context) {
  try {
    const { request, env } = context;
    const db = getDb(env);

    if (!db) {
      return new Response(
        JSON.stringify({
          success: false,
          error: "D1 Database binding 'retail' not found."
        }),
        { status: 500, headers: corsHeaders }
      );
    }

    await ensureBusinessTable(db);

    const url = new URL(request.url);
    const statusFilter = String(url.searchParams.get("status") || "").trim().toLowerCase();
    const serviceCode = String(url.searchParams.get("serviceCode") || "").trim();

    const conditions = [];
    const params = [];

    if (statusFilter && statusFilter !== "all" && ALLOWED_STATUSES.has(statusFilter)) {
      conditions.push("status = ?");
      params.push(statusFilter);
    }

    if (serviceCode && serviceCode !== "all") {
      conditions.push("serviceCode = ?");
      params.push(serviceCode);
    }

    const sql = conditions.length
      ? `SELECT * FROM business WHERE ${conditions.join(" AND ")} ORDER BY id DESC`
      : `SELECT * FROM business ORDER BY id DESC`;

    const stmt = params.length ? db.prepare(sql).bind(...params) : db.prepare(sql);
    const { results } = await stmt.all();

    return new Response(
      JSON.stringify({
        success: true,
        count: Array.isArray(results) ? results.length : 0,
        data: results || []
      }),
      { status: 200, headers: corsHeaders }
    );
  } catch (err) {
    return new Response(
      JSON.stringify({
        success: false,
        error: err?.message || "Failed to fetch business requests."
      }),
      { status: 500, headers: corsHeaders }
    );
  }
}

export async function onRequestPut(context) {
  try {
    const { request, env } = context;
    const db = getDb(env);

    if (!db) {
      return new Response(
        JSON.stringify({
          success: false,
          error: "D1 Database binding 'retail' not found."
        }),
        { status: 500, headers: corsHeaders }
      );
    }

    await ensureBusinessTable(db);

    const body = await request.json().catch(() => null);
    const id = Number(body?.id);
    const status = String(body?.status || "").trim().toLowerCase();

    if (!Number.isInteger(id) || id <= 0 || !ALLOWED_STATUSES.has(status)) {
      return new Response(
        JSON.stringify({
          success: false,
          error: "Valid numeric id and status are required."
        }),
        { status: 400, headers: corsHeaders }
      );
    }

    await db
      .prepare("UPDATE business SET status = ? WHERE id = ?")
      .bind(status, id)
      .run();

    return new Response(
      JSON.stringify({
        success: true,
        message: "Status updated successfully."
      }),
      { status: 200, headers: corsHeaders }
    );
  } catch (err) {
    return new Response(
      JSON.stringify({
        success: false,
        error: err?.message || "Status update error."
      }),
      { status: 500, headers: corsHeaders }
    );
  }
}

export async function onRequestOptions() {
  return new Response(null, {
    status: 204,
    headers: corsHeaders
  });
}
