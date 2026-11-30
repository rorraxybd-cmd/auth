export async function onRequest(context) {
  const { request, env } = context;

  const corsHeaders = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  };

  if (request.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  const json = (data, status = 200) =>
    new Response(JSON.stringify(data), {
      status,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });

  const db = env.retail || env.DB;
  if (!db) {
    return json({ success: false, error: "Database binding not found" }, 500);
  }

  const BDT_RATE = parseFloat(env.BDT_RATE || "120");
  const MAX_PRODUCTS_PER_SELLER = 50;

  // Commission Configuration
  const RETAIL_PLATFORM_FEE_RATE = 8;      // 8% Retail Platform Commission
  const RETAIL_AFFILIATE_FEE_RATE = 7;     // 7% Retail Affiliate Commission (BDT or USD based on checkout currency)
  const RETAIL_TOTAL_COMMISSION_RATE = RETAIL_PLATFORM_FEE_RATE + RETAIL_AFFILIATE_FEE_RATE; // 15%

  const WHOLESALE_PLATFORM_FEE_RATE = 5;   // 5% Wholesale Platform Commission
  const WHOLESALE_AFFILIATE_FEE_RATE = 2;  // 2% Wholesale Affiliate Commission
  const WHOLESALE_TOTAL_COMMISSION_RATE = WHOLESALE_PLATFORM_FEE_RATE + WHOLESALE_AFFILIATE_FEE_RATE; // 7%

  function enrichProductData(row) {
    if (!row || typeof row !== "object") return row;

    const rPlatRate = parseFloat(row.platform_commission_rate) || RETAIL_PLATFORM_FEE_RATE;
    const rAffRate = parseFloat(row.affiliate_commission_rate) || RETAIL_AFFILIATE_FEE_RATE;
    const rTotalRate = parseFloat(row.total_commission_rate) || (rPlatRate + rAffRate);

    const wPlatRate = parseFloat(row.wholesale_platform_commission_rate) || WHOLESALE_PLATFORM_FEE_RATE;
    const wAffRate = parseFloat(row.wholesale_affiliate_commission_rate) || WHOLESALE_AFFILIATE_FEE_RATE;
    const wTotalRate = wPlatRate + wAffRate;

    const retailNetMultiplier = Math.max(0, (100 - rTotalRate) / 100);
    const wholesaleNetMultiplier = Math.max(0, (100 - wTotalRate) / 100);

    // 1. Retail Price & Wholesale Sample (1 pc) Price — Always Synced!
    const rUsd = parseFloat(row.retail_min_price ?? row.price) || 0;
    const rBdt =
      row.retail_min_price_bdt != null && row.retail_min_price_bdt !== ""
        ? Math.round(parseFloat(row.retail_min_price_bdt))
        : Math.round(rUsd * BDT_RATE);

    // 2. Wholesale 3-Price System (Sample 1 pc + Tier 1 Qty + Tier 2 Qty) in USD
    const tier1Qty = Math.max(2, parseInt(row.moq, 10) || 10);
    const tier2Qty = Math.max(tier1Qty + 1, parseInt(row.wholesale_tier2_qty, 10) || 50);

    const wSampleUsd = rUsd; // Sample (1 pc) equals Retail Price
    const wTier1Usd = parseFloat(row.wholesale_min_price) || 0;
    const wTier2Usd = parseFloat(row.wholesale_max_price) || 0;

    const wSampleBdt = rBdt;
    const wTier1Bdt =
      row.wholesale_min_price_bdt != null && row.wholesale_min_price_bdt !== ""
        ? Math.round(parseFloat(row.wholesale_min_price_bdt))
        : Math.round(wTier1Usd * BDT_RATE);
    const wTier2Bdt =
      row.wholesale_max_price_bdt != null && row.wholesale_max_price_bdt !== ""
        ? Math.round(parseFloat(row.wholesale_max_price_bdt))
        : Math.round(wTier2Usd * BDT_RATE);

    // Structured Wholesale 3-Price Tiers with Quantity
    const wholesale_tiers = [
      {
        tier: "sample",
        label: "Sample (1 pc)",
        min_qty: 1,
        max_qty: 1,
        qty_label: "1 pc",
        price_usd: Number(wSampleUsd.toFixed(2)),
        price_bdt: wSampleBdt,
        affiliate_commission_rate: wAffRate,
        affiliate_earn_usd: Number((wSampleUsd * (wAffRate / 100)).toFixed(2)),
        affiliate_earn_bdt: Math.round(wSampleBdt * (wAffRate / 100)),
        seller_net_usd: Number((wSampleUsd * wholesaleNetMultiplier).toFixed(2)),
        seller_net_bdt: Math.round(wSampleBdt * wholesaleNetMultiplier),
      },
      {
        tier: "tier_1",
        label: `Tier 1 (${tier1Qty}+ pcs)`,
        min_qty: tier1Qty,
        max_qty: tier2Qty - 1,
        qty_label: `${tier1Qty}–${tier2Qty - 1} pcs`,
        price_usd: Number(wTier1Usd.toFixed(2)),
        price_bdt: wTier1Bdt,
        affiliate_commission_rate: wAffRate,
        affiliate_earn_usd: Number((wTier1Usd * (wAffRate / 100)).toFixed(2)),
        affiliate_earn_bdt: Math.round(wTier1Bdt * (wAffRate / 100)),
        seller_net_usd: Number((wTier1Usd * wholesaleNetMultiplier).toFixed(2)),
        seller_net_bdt: Math.round(wTier1Bdt * wholesaleNetMultiplier),
      },
      {
        tier: "tier_2",
        label: `Tier 2 (${tier2Qty}+ pcs)`,
        min_qty: tier2Qty,
        max_qty: null,
        qty_label: `${tier2Qty}+ pcs`,
        price_usd: Number(wTier2Usd.toFixed(2)),
        price_bdt: wTier2Bdt,
        affiliate_commission_rate: wAffRate,
        affiliate_earn_usd: Number((wTier2Usd * (wAffRate / 100)).toFixed(2)),
        affiliate_earn_bdt: Math.round(wTier2Bdt * (wAffRate / 100)),
        seller_net_usd: Number((wTier2Usd * wholesaleNetMultiplier).toFixed(2)),
        seller_net_bdt: Math.round(wTier2Bdt * wholesaleNetMultiplier),
      },
    ];

    return {
      ...row,
      // Commission Rates
      platform_commission_rate: rPlatRate,
      affiliate_commission_rate: rAffRate,
      total_commission_rate: rTotalRate,
      wholesale_platform_commission_rate: wPlatRate,
      wholesale_affiliate_commission_rate: wAffRate,
      wholesale_total_commission_rate: wTotalRate,

      // Retail Dual Currency (Direct BDT & USD for Customer & Cart)
      price: Number(rUsd.toFixed(2)),
      price_bdt: rBdt,
      free_shipping: true,
      retail_min_price: Number(rUsd.toFixed(2)),
      retail_max_price: Number(rUsd.toFixed(2)),
      retail_min_price_bdt: rBdt,
      retail_max_price_bdt: rBdt,
      retail_range_usd: `$${rUsd.toFixed(2)} (FREE SHIPPING)`,
      retail_range_bdt: `৳${rBdt.toLocaleString("en-US")} (FREE SHIPPING)`,
      seller_net_retail_usd: `$${(rUsd * retailNetMultiplier).toFixed(2)}`,
      seller_net_retail_bdt: `৳${Math.round(rBdt * retailNetMultiplier).toLocaleString("en-US")}`,
      affiliate_earn_retail_usd: `$${(rUsd * (rAffRate / 100)).toFixed(2)}`,
      affiliate_earn_retail_bdt: `৳${Math.round(rBdt * (rAffRate / 100)).toLocaleString("en-US")}`,

      // Wholesale 3-Price System (USD Primary + BDT Reference)
      wholesale_sample_price: Number(wSampleUsd.toFixed(2)),
      wholesale_sample_price_bdt: wSampleBdt,
      wholesale_min_price: Number(wTier1Usd.toFixed(2)),
      wholesale_max_price: Number(wTier2Usd.toFixed(2)),
      wholesale_min_price_bdt: wTier1Bdt,
      wholesale_max_price_bdt: wTier2Bdt,
      moq: tier1Qty,
      wholesale_tier2_qty: tier2Qty,
      wholesale_tiers,
      wholesale_summary_usd: `Sample (1 pc): $${wSampleUsd.toFixed(2)} | ${tier1Qty}+ pcs: $${wTier1Usd.toFixed(2)} | ${tier2Qty}+ pcs: $${wTier2Usd.toFixed(2)}`,
      bdt_rate: BDT_RATE,
    };
  }

  try {
    const url = new URL(request.url);

    if (request.method === "GET") {
      const productCode = url.searchParams.get("code") || url.searchParams.get("id");
      const sku = url.searchParams.get("sku");
      const sellerId = url.searchParams.get("seller_id");
      const mode = url.searchParams.get("mode");
      const category = url.searchParams.get("category");

      let query = "SELECT * FROM products";
      const params = [];
      const conditions = [];

      if (productCode) {
        conditions.push("(product_code = ? OR id = ? OR UPPER(TRIM(sku)) = UPPER(TRIM(?)))");
        params.push(productCode.trim(), productCode.trim(), productCode.trim());
      }
      if (sku) {
        conditions.push("UPPER(TRIM(sku)) = UPPER(TRIM(?))");
        params.push(sku.trim());
      }
      if (sellerId) {
        conditions.push("seller_id = ?");
        params.push(sellerId.trim());
      }
      if (category && category.toLowerCase() !== "all") {
        conditions.push("LOWER(TRIM(category)) = LOWER(TRIM(?))");
        params.push(category.trim());
      }
      if (mode && mode.toLowerCase() !== "all") {
        const cleanMode = mode.toLowerCase().trim();
        if (cleanMode === "wholesale" || cleanMode === "retail") {
          conditions.push("(LOWER(upload_mode) = ? OR LOWER(upload_mode) = 'both' OR upload_mode IS NULL OR upload_mode = '')");
          params.push(cleanMode);
        } else {
          conditions.push("LOWER(upload_mode) = ?");
          params.push(cleanMode);
        }
      }

      if (conditions.length > 0) query += " WHERE " + conditions.join(" AND ");
      query += " ORDER BY created_at DESC";

      const { results } = await db.prepare(query).bind(...params).all();
      const data = (results || []).map(enrichProductData);
      return json({
        success: true,
        data,
        bdt_rate: BDT_RATE,
        platform_commission_rate: RETAIL_PLATFORM_FEE_RATE,
        affiliate_commission_rate: RETAIL_AFFILIATE_FEE_RATE,
        wholesale_platform_commission_rate: WHOLESALE_PLATFORM_FEE_RATE,
        wholesale_affiliate_commission_rate: WHOLESALE_AFFILIATE_FEE_RATE,
      });
    }

    if (request.method === "POST") {
      const body = await request.json();

      if (!body.sku || String(body.sku).trim().length < 3) {
        return json({ success: false, error: "SKU is required (min 3 chars)." }, 400);
      }
      if (!body.title) {
        return json({ success: false, error: "Title is required." }, 400);
      }

      if (body.seller_id) {
        const countRow = await db
          .prepare("SELECT COUNT(*) as total FROM products WHERE seller_id = ?")
          .bind(body.seller_id)
          .first();
        if ((countRow?.total || 0) >= MAX_PRODUCTS_PER_SELLER) {
          return json({ success: false, error: `Maximum ${MAX_PRODUCTS_PER_SELLER} products allowed per seller.` }, 403);
        }
      }

      const cleanSku = String(body.sku).trim().toUpperCase();
      const existing = await db
        .prepare("SELECT id FROM products WHERE UPPER(TRIM(sku)) = ?")
        .bind(cleanSku)
        .first();
      if (existing) {
        return json({ success: false, error: "SKU already exists. Use a unique SKU." }, 409);
      }

      // Single Retail/Sample price input automatically sets both Retail & Wholesale Sample (1 pc)
      const rUsd = parseFloat(body.retail_min_price ?? body.price ?? body.wholesale_sample_price) || 0;
      const rBdt =
        body.retail_min_price_bdt != null && body.retail_min_price_bdt !== ""
          ? Math.round(parseFloat(body.retail_min_price_bdt))
          : Math.round(rUsd * BDT_RATE);

      // Wholesale Tier 1 & Tier 2 (USD primary)
      const wTier1Usd = parseFloat(body.wholesale_min_price) || 0;
      const wTier2Usd = parseFloat(body.wholesale_max_price) || 0;
      const wTier1Bdt =
        body.wholesale_min_price_bdt != null && body.wholesale_min_price_bdt !== ""
          ? Math.round(parseFloat(body.wholesale_min_price_bdt))
          : Math.round(wTier1Usd * BDT_RATE);
      const wTier2Bdt =
        body.wholesale_max_price_bdt != null && body.wholesale_max_price_bdt !== ""
          ? Math.round(parseFloat(body.wholesale_max_price_bdt))
          : Math.round(wTier2Usd * BDT_RATE);

      const tier1Qty = Math.max(2, parseInt(body.moq, 10) || 10);
      const tier2Qty = Math.max(tier1Qty + 1, parseInt(body.wholesale_tier2_qty, 10) || 50);

      const insertQuery = `
        INSERT INTO products (
          seller_id, seller_email, product_code, sku, title, upload_mode, category,
          retail_min_price, retail_max_price, retail_min_price_bdt, retail_max_price_bdt,
          wholesale_min_price, wholesale_max_price, wholesale_min_price_bdt, wholesale_max_price_bdt,
          wholesale_tier2_qty,
          platform_commission_rate, affiliate_commission_rate,
          wholesale_platform_commission_rate, wholesale_affiliate_commission_rate,
          total_commission_rate,
          stock, moq, discount_rate, image_url, images_json, variants_sku_json,
          video_url, youtube_video, youtube_live, facebook_live,
          target_country, allow_custom_note, chat_with_seller, description, like_count, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, datetime('now'))
      `;

      const result = await db
        .prepare(insertQuery)
        .bind(
          body.seller_id || null,
          body.seller_email || null,
          body.product_code || cleanSku,
          cleanSku,
          body.title.trim(),
          body.upload_mode || "both",
          body.category || null,
          rUsd,
          rUsd,
          rBdt,
          rBdt,
          wTier1Usd,
          wTier2Usd,
          wTier1Bdt,
          wTier2Bdt,
          tier2Qty,
          RETAIL_PLATFORM_FEE_RATE,
          RETAIL_AFFILIATE_FEE_RATE,
          WHOLESALE_PLATFORM_FEE_RATE,
          WHOLESALE_AFFILIATE_FEE_RATE,
          RETAIL_TOTAL_COMMISSION_RATE,
          parseInt(body.stock, 10) || 0,
          tier1Qty,
          body.discount_rate ?? "0",
          body.image_url || null,
          body.images_json ? (typeof body.images_json === "string" ? body.images_json : JSON.stringify(body.images_json)) : null,
          body.variants_sku_json ? (typeof body.variants_sku_json === "string" ? body.variants_sku_json : JSON.stringify(body.variants_sku_json)) : null,
          body.video_url || null,
          body.youtube_video || null,
          body.youtube_live || null,
          body.facebook_live || null,
          body.target_country || "bd",
          body.allow_custom_note !== undefined ? (body.allow_custom_note ? 1 : 0) : 1,
          body.chat_with_seller !== undefined ? (body.chat_with_seller ? 1 : 0) : 1,
          body.description || null
        )
        .run();

      return json({
        success: true,
        message: "Product uploaded successfully!",
        id: result.meta?.last_row_id ?? null,
        sku: cleanSku,
        retail_usd: rUsd,
        retail_bdt: rBdt,
        wholesale_sample_usd: rUsd,
        bdt_rate: BDT_RATE,
      });
    }

    if (request.method === "PUT") {
      const body = await request.json();
      const targetId = body.id || url.searchParams.get("id") || body.product_code || body.sku;
      if (!targetId) return json({ success: false, error: "Product ID / SKU is required." }, 400);

      const target = await db
        .prepare("SELECT id, sku, like_count FROM products WHERE id = ? OR product_code = ? OR UPPER(TRIM(sku)) = UPPER(TRIM(?)) LIMIT 1")
        .bind(targetId, targetId, targetId)
        .first();
      if (!target) return json({ success: false, error: "Product not found." }, 404);

      if (body.increment_view) {
        const nextViews = (parseInt(target.like_count, 10) || 0) + 1;
        await db.prepare("UPDATE products SET like_count = ? WHERE id = ?").bind(nextViews, target.id).run();
        return json({ success: true, message: "View recorded", views: nextViews });
      }

      if (body.sku) {
        const newSku = String(body.sku).trim().toUpperCase();
        const dup = await db
          .prepare("SELECT id FROM products WHERE UPPER(TRIM(sku)) = ? AND id != ?")
          .bind(newSku, target.id)
          .first();
        if (dup) return json({ success: false, error: "SKU already exists." }, 409);
      }

      // Keep retail_max_price synced with retail_min_price
      if (body.retail_min_price !== undefined && body.retail_max_price === undefined) {
        body.retail_max_price = body.retail_min_price;
      }
      if (body.retail_min_price_bdt !== undefined && body.retail_max_price_bdt === undefined) {
        body.retail_max_price_bdt = body.retail_min_price_bdt;
      }

      const allowedFields = [
        "sku", "title", "upload_mode", "category", "seller_email",
        "retail_min_price", "retail_max_price", "retail_min_price_bdt", "retail_max_price_bdt",
        "wholesale_min_price", "wholesale_max_price", "wholesale_min_price_bdt", "wholesale_max_price_bdt",
        "wholesale_tier2_qty",
        "wholesale_platform_commission_rate", "wholesale_affiliate_commission_rate",
        "platform_commission_rate", "affiliate_commission_rate", "total_commission_rate",
        "stock", "moq", "discount_rate", "image_url", "images_json", "variants_sku_json",
        "video_url", "youtube_video", "youtube_live", "facebook_live",
        "target_country", "allow_custom_note", "chat_with_seller", "description",
      ];

      const setParts = [];
      const values = [];

      for (const field of allowedFields) {
        if (body[field] === undefined) continue;
        let val = body[field];
        if (field === "sku" && val !== null) val = String(val).trim().toUpperCase();
        if ((field === "images_json" || field === "variants_sku_json") && val !== null && typeof val !== "string") {
          val = JSON.stringify(val);
        }
        if (field === "allow_custom_note" || field === "chat_with_seller") val = val ? 1 : 0;
        setParts.push(`${field} = ?`);
        values.push(val);
      }

      if (setParts.length === 0) return json({ success: false, error: "No fields to update." }, 400);
      values.push(target.id);

      const result = await db
        .prepare(`UPDATE products SET ${setParts.join(", ")} WHERE id = ?`)
        .bind(...values)
        .run();

      return json({
        success: true,
        message: "Product updated successfully!",
        changes: result.meta?.changes ?? 0,
      });
    }

    if (request.method === "DELETE") {
      const deleteId = url.searchParams.get("id") || url.searchParams.get("sku") || url.pathname.split("/").pop();
      if (!deleteId || deleteId === "products") {
        return json({ success: false, error: "Valid Product ID / SKU is required." }, 400);
      }

      const result = await db
        .prepare("DELETE FROM products WHERE id = ? OR product_code = ? OR UPPER(TRIM(sku)) = UPPER(TRIM(?))")
        .bind(deleteId, deleteId, deleteId)
        .run();

      return json({
        success: true,
        message: "Product deleted successfully!",
        changes: result.meta?.changes ?? 0,
      });
    }

    return json({ success: false, error: "Method not allowed." }, 405);
  } catch (err) {
    return json({ success: false, error: err.message }, 500);
  }
}
