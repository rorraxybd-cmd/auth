export async function onRequest(context) {
  const { request, env } = context;

  const corsHeaders = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate",
    "Pragma": "no-cache",
    "Expires": "0",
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

  // Ensure optional columns exist safely in D1 for Retail, Wholesale, Maker & YouTube media
  for (const col of [
    "videos_json TEXT",
    "wholesale_tier2_qty INTEGER DEFAULT 300",
    "retail_qty INTEGER DEFAULT 1",
    "brand_name TEXT",
    "seller_logo TEXT",
    "view_count INTEGER DEFAULT 0",
    "wholesale_free_shipping INTEGER DEFAULT 1",
    "youtube_url TEXT",
    "youtube_shorts_url TEXT",
    "youtube_embed_url TEXT",
    "youtube_embed_html TEXT",
    "youtube_video_type TEXT",
    "youtube_source_type TEXT",
    "currency TEXT DEFAULT 'USD'",
    "item_type TEXT"
  ]) {
    try {
      await db.prepare(`ALTER TABLE products ADD COLUMN ${col}`).run();
    } catch (_) {}
  }

  const BDT_RATE = parseFloat(env.BDT_RATE || "120");
  const MAX_PRODUCTS_PER_SELLER = 60;
  const PLATFORM_FEE_RATE = 8;
  const AFFILIATE_FEE_RATE = 7;
  const TOTAL_COMMISSION_RATE = PLATFORM_FEE_RATE + AFFILIATE_FEE_RATE;
  const WHOLESALE_FEE_RATE = 7;

  function formatRange(min, max, symbol, isBdt = false) {
    const minVal = isBdt ? Math.round(min) : Number(min.toFixed(2));
    const maxVal = isBdt ? Math.round(max) : Number(max.toFixed(2));
    const fmt = (n) => (isBdt ? n.toLocaleString("en-US") : n.toString());
    if (minVal <= 0 && maxVal <= 0) return `${symbol}0`;
    if (maxVal === minVal || maxVal === 0) return `${symbol}${fmt(minVal)}`;
    const low = Math.min(minVal, maxVal);
    const high = Math.max(minVal, maxVal);
    return `${symbol}${fmt(low)} – ${symbol}${fmt(high)}`;
  }

  function extractAllVideos(row) {
    const list = [];
    const pushClean = (val) => {
      const s = String(val || "").trim();
      if (s && /^https?:\/\//i.test(s) && !list.includes(s)) list.push(s);
    };
    pushClean(row.video_url);
    pushClean(row.youtube_url);
    pushClean(row.youtube_shorts_url);
    pushClean(row.youtube_video);
    if (row.videos_json) {
      try {
        const parsed = typeof row.videos_json === "string" ? JSON.parse(row.videos_json) : row.videos_json;
        if (Array.isArray(parsed)) {
          parsed.forEach((item) => {
            if (typeof item === "string") pushClean(item);
            else if (item && item.url) pushClean(item.url);
          });
        }
      } catch (_) {}
    }
    return list;
  }

  function enrichProductData(row) {
    if (!row || typeof row !== "object") return row;

    const platRate = parseFloat(row.platform_commission_rate) || PLATFORM_FEE_RATE;
    const affRate = parseFloat(row.affiliate_commission_rate) || AFFILIATE_FEE_RATE;
    const totalRate = parseFloat(row.total_commission_rate) || (platRate + affRate);
    const netMultiplier = Math.max(0, (100 - totalRate) / 100);
    const wholesaleNetMultiplier = Math.max(0, (100 - WHOLESALE_FEE_RATE) / 100);
    const affMultiplier = affRate / 100;
    const platMultiplier = platRate / 100;

    // Retail & Sample Price
    const rMinUsd = Number(parseFloat(row.retail_min_price) || 0);
    const rMaxUsd = Number(parseFloat(row.retail_max_price) || rMinUsd);
    const rMinBdt =
      row.retail_min_price_bdt != null && row.retail_min_price_bdt !== "" && Number(row.retail_min_price_bdt) > 0
        ? Math.round(parseFloat(row.retail_min_price_bdt))
        : Math.round(rMinUsd * BDT_RATE);
    const rMaxBdt =
      row.retail_max_price_bdt != null && row.retail_max_price_bdt !== "" && Number(row.retail_max_price_bdt) > 0
        ? Math.round(parseFloat(row.retail_max_price_bdt))
        : Math.round(rMaxUsd * BDT_RATE);

    // Wholesale Tier 1 (100+) & Tier 2 (300+) exact preservation
    const wMinUsd = Number(parseFloat(row.wholesale_min_price) || 0);
    const wMaxUsd = Number(parseFloat(row.wholesale_max_price) || 0);
    const wMinBdt =
      row.wholesale_min_price_bdt != null && row.wholesale_min_price_bdt !== "" && Number(row.wholesale_min_price_bdt) > 0
        ? Math.round(parseFloat(row.wholesale_min_price_bdt))
        : Math.round(wMinUsd * BDT_RATE);
    const wMaxBdt =
      row.wholesale_max_price_bdt != null && row.wholesale_max_price_bdt !== "" && Number(row.wholesale_max_price_bdt) > 0
        ? Math.round(parseFloat(row.wholesale_max_price_bdt))
        : Math.round(wMaxUsd * BDT_RATE);

    const tier1Qty = parseInt(row.moq) || 100;
    const tier2Qty = parseInt(row.wholesale_tier2_qty) || 300;
    const retailQty = parseInt(row.retail_qty) || 1;
    const videosList = extractAllVideos(row);
    const resolvedYoutubeUrl = String(
      row.youtube_url || row.youtube_shorts_url || row.youtube_video || ""
    ).trim() || null;
    const isMakerItem =
      String(row.upload_mode || "").toLowerCase() === "maker" ||
      String(row.currency || "").toUpperCase() === "BDT" ||
      ["element", "tools", "machine"].includes(String(row.category || "").toLowerCase());

    const makerTier1Qty = retailQty;
    const makerTier1Bdt = rMinBdt;
    const makerTier2Qty = tier1Qty;
    const makerTier2Bdt = wMinBdt;
    const makerTier3Qty = tier2Qty;
    const makerTier3Bdt = wMaxBdt;

    return {
      ...row,
      is_maker_item: isMakerItem,
      video_url: videosList[0] || resolvedYoutubeUrl || row.video_url || null,
      videos_list: videosList,
      youtube_url: resolvedYoutubeUrl,
      youtube_shorts_url: row.youtube_shorts_url || (row.youtube_video_type === "shorts" ? resolvedYoutubeUrl : null),
      youtube_embed_url: row.youtube_embed_url || null,
      youtube_embed_html: row.youtube_embed_html || null,
      youtube_video_type: row.youtube_video_type || null,
      youtube_source_type: row.youtube_source_type || null,
      platform_commission_rate: platRate,
      affiliate_commission_rate: affRate,
      total_commission_rate: totalRate,

      // Retail fields
      retail_qty: retailQty,
      retail_min_price: rMinUsd,
      retail_max_price: rMaxUsd,
      retail_price_bdt: rMinBdt,
      retail_min_price_bdt: rMinBdt,
      retail_max_price_bdt: rMaxBdt,
      retail_range_usd: formatRange(rMinUsd, rMaxUsd, "$", false),
      retail_range_bdt: formatRange(rMinBdt, rMaxBdt, "৳", true),
      seller_net_retail_usd: formatRange(rMinUsd * netMultiplier, rMaxUsd * netMultiplier, "$", false),
      seller_net_retail_bdt: formatRange(rMinBdt * netMultiplier, rMaxBdt * netMultiplier, "৳", true),
      affiliate_earn_retail_usd: formatRange(rMinUsd * affMultiplier, rMaxUsd * affMultiplier, "$", false),
      affiliate_earn_retail_bdt: formatRange(rMinBdt * affMultiplier, rMaxBdt * affMultiplier, "৳", true),
      platform_earn_retail_usd: formatRange(rMinUsd * platMultiplier, rMaxUsd * platMultiplier, "$", false),
      platform_earn_retail_bdt: formatRange(rMinBdt * platMultiplier, rMaxBdt * platMultiplier, "৳", true),

      // Wholesale fields + Sample Price with Free Shipping
      moq: tier1Qty,
      wholesale_tier2_qty: tier2Qty,
      wholesale_sample_price: rMinUsd,
      wholesale_sample_price_bdt: rMinBdt,
      wholesale_sample_label: `$${rMinUsd.toFixed(2)} (FREE SHIPPING)`,
      wholesale_free_shipping: true,
      wholesale_min_price: wMinUsd,
      wholesale_max_price: wMaxUsd,
      wholesale_min_price_bdt: wMinBdt,
      wholesale_max_price_bdt: wMaxBdt,
      wholesale_range_usd: formatRange(wMinUsd, wMaxUsd || wMinUsd, "$", false),
      wholesale_range_bdt: formatRange(wMinBdt, wMaxBdt || wMinBdt, "৳", true),
      seller_net_wholesale_usd: formatRange(wMinUsd * wholesaleNetMultiplier, (wMaxUsd || wMinUsd) * wholesaleNetMultiplier, "$", false),
      seller_net_wholesale_bdt: formatRange(wMinBdt * wholesaleNetMultiplier, (wMaxBdt || wMinBdt) * wholesaleNetMultiplier, "৳", true),

      // Maker BDT 3-tier pricing summary
      maker_tier1_qty: makerTier1Qty,
      maker_tier1_price_bdt: makerTier1Bdt,
      maker_tier2_qty: makerTier2Qty,
      maker_tier2_price_bdt: makerTier2Bdt,
      maker_tier3_qty: makerTier3Qty,
      maker_tier3_price_bdt: makerTier3Bdt,
      maker_tiers: [
        { tier: 1, qty: makerTier1Qty, price_bdt: makerTier1Bdt },
        { tier: 2, qty: makerTier2Qty, price_bdt: makerTier2Bdt },
        { tier: 3, qty: makerTier3Qty, price_bdt: makerTier3Bdt }
      ],
      wholesale_tiers: [
        { label: "Sample", qty: 1, price_usd: rMinUsd, price_bdt: rMinBdt, free_shipping: true },
        { label: `${tier1Qty}+`, qty: tier1Qty, price_usd: wMinUsd, price_bdt: wMinBdt, free_shipping: false },
        { label: `${tier2Qty}+`, qty: tier2Qty, price_usd: wMaxUsd, price_bdt: wMaxBdt, free_shipping: false }
      ],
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
      if (sellerId && sellerId.trim().toUpperCase() !== "ADMIN-UNLIMITED" && sellerId.trim().toUpperCase() !== "ALL") {
        conditions.push("(seller_id = ? OR LOWER(TRIM(upload_mode)) = 'maker')");
        params.push(sellerId.trim());
      }
      if (category && category.toLowerCase() !== "all") {
        conditions.push("LOWER(TRIM(category)) = LOWER(TRIM(?))");
        params.push(category.trim());
      }
      if (mode && mode.toLowerCase() !== "all") {
        const cleanMode = mode.toLowerCase().trim();
        if (cleanMode === "wholesale" || cleanMode === "retail") {
          conditions.push("(LOWER(TRIM(upload_mode)) = ? OR LOWER(TRIM(upload_mode)) = 'both' OR upload_mode IS NULL OR TRIM(upload_mode) = '')");
          params.push(cleanMode);
        } else {
          conditions.push("LOWER(TRIM(upload_mode)) = ?");
          params.push(cleanMode);
        }
      }

      if (conditions.length > 0) query += " WHERE " + conditions.join(" AND ");
      query += " ORDER BY id DESC, created_at DESC";

      const { results } = await db.prepare(query).bind(...params).all();
      const data = [];
      for (const row of results || []) {
        const enriched = enrichProductData(row);
        const vids = enriched.videos_list || [];
        if (vids.length > 1 && !productCode && !sku && !sellerId) {
          vids.forEach((vUrl, vIdx) => {
            data.push({
              ...enriched,
              id: vIdx === 0 ? enriched.id : `${enriched.id}_v${vIdx + 1}`,
              parent_product_id: enriched.id,
              video_url: vUrl,
            });
          });
        } else {
          data.push(enriched);
        }
      }

      return json({
        success: true,
        data,
        bdt_rate: BDT_RATE,
        platform_commission_rate: PLATFORM_FEE_RATE,
        affiliate_commission_rate: AFFILIATE_FEE_RATE,
        total_commission_rate: TOTAL_COMMISSION_RATE,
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

      if (body.seller_id && !body.admin_unlimited && String(body.seller_id).toUpperCase() !== "ADMIN-UNLIMITED") {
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

      // Exact Retail & Wholesale Price Parsing (supports both USD and direct BDT Maker tiers)
      const rMin = Number(parseFloat(body.retail_min_price) || 0);
      const rMax = Number(parseFloat(body.retail_max_price) || rMin);
      const wMin = Number(parseFloat(body.wholesale_min_price) || 0);
      const wMax = Number(parseFloat(body.wholesale_max_price) || 0);

      const rawRetailBdtInput =
        body.retail_price_bdt !== undefined && body.retail_price_bdt !== null && body.retail_price_bdt !== ""
          ? body.retail_price_bdt
          : body.retail_min_price_bdt;

      const rMinBdt = rawRetailBdtInput != null && rawRetailBdtInput !== "" && Number(rawRetailBdtInput) > 0
        ? Math.round(parseFloat(rawRetailBdtInput))
        : Math.round(rMin * BDT_RATE);
      const rMaxBdt = body.retail_max_price_bdt != null && body.retail_max_price_bdt !== "" && Number(body.retail_max_price_bdt) > 0
        ? Math.round(parseFloat(body.retail_max_price_bdt))
        : rMinBdt;
      const wMinBdt = body.wholesale_min_price_bdt != null && body.wholesale_min_price_bdt !== "" && Number(body.wholesale_min_price_bdt) > 0
        ? Math.round(parseFloat(body.wholesale_min_price_bdt))
        : Math.round(wMin * BDT_RATE);
      const wMaxBdt = body.wholesale_max_price_bdt != null && body.wholesale_max_price_bdt !== "" && Number(body.wholesale_max_price_bdt) > 0
        ? Math.round(parseFloat(body.wholesale_max_price_bdt))
        : Math.round(wMax * BDT_RATE);

      const videosArr = Array.isArray(body.videos_json)
        ? body.videos_json
        : typeof body.videos_json === "string" && body.videos_json.trim()
        ? JSON.parse(body.videos_json)
        : body.video_url
        ? [body.video_url]
        : [];
      const firstVideoUrl = typeof videosArr[0] === "string" ? videosArr[0] : videosArr[0]?.url;
      const resolvedYtLink = body.youtube_url || body.youtube_shorts_url || body.youtube_video || null;
      const primaryVideo = body.video_url || firstVideoUrl || resolvedYtLink || body.youtube_embed_html || null;

      const insertQuery = `
        INSERT INTO products (
          seller_id, seller_email, brand_name, seller_logo, product_code, sku, title, upload_mode, category, item_type, currency,
          retail_qty, retail_min_price, retail_max_price, retail_min_price_bdt, retail_max_price_bdt,
          wholesale_min_price, wholesale_max_price, wholesale_min_price_bdt, wholesale_max_price_bdt,
          platform_commission_rate, affiliate_commission_rate, total_commission_rate,
          stock, moq, wholesale_tier2_qty, discount_rate, image_url, images_json, variants_sku_json,
          video_url, videos_json, youtube_url, youtube_shorts_url, youtube_embed_url, youtube_embed_html,
          youtube_video_type, youtube_source_type, youtube_video, youtube_live, facebook_live,
          target_country, allow_custom_note, chat_with_seller, description, like_count, view_count, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, datetime('now'))
      `;

      const result = await db
        .prepare(insertQuery)
        .bind(
          body.seller_id || null,
          body.seller_email || null,
          body.brand_name || null,
          body.seller_logo || null,
          body.product_code || cleanSku,
          cleanSku,
          body.title.trim().slice(0, 250),
          (body.upload_mode || "both").toLowerCase().trim(),
          body.category || null,
          body.item_type || null,
          body.currency || "USD",
          parseInt(body.retail_qty) || 1,
          rMin,
          rMax,
          rMinBdt,
          rMaxBdt,
          wMin,
          wMax,
          wMinBdt,
          wMaxBdt,
          PLATFORM_FEE_RATE,
          AFFILIATE_FEE_RATE,
          TOTAL_COMMISSION_RATE,
          parseInt(body.stock) || 0,
          parseInt(body.moq) || 100,
          parseInt(body.wholesale_tier2_qty) || 300,
          body.discount_rate ?? "0",
          body.image_url || null,
          body.images_json ? (typeof body.images_json === "string" ? body.images_json : JSON.stringify(body.images_json)) : null,
          body.variants_sku_json ? (typeof body.variants_sku_json === "string" ? body.variants_sku_json : JSON.stringify(body.variants_sku_json)) : null,
          primaryVideo,
          videosArr.length ? JSON.stringify(videosArr) : null,
          resolvedYtLink,
          body.youtube_shorts_url || null,
          body.youtube_embed_url || null,
          body.youtube_embed_html || null,
          body.youtube_video_type || null,
          body.youtube_source_type || null,
          resolvedYtLink,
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
        retail_min_price: rMin,
        wholesale_min_price: wMin,
        wholesale_max_price: wMax,
        bdt_rate: BDT_RATE,
      });
    }

    if (request.method === "PUT") {
      const body = await request.json();
      const rawId = String(body.parent_product_id || body.id || url.searchParams.get("id") || body.product_code || body.sku || "").replace(/_v\d+$/, "").trim();
      if (!rawId) return json({ success: false, error: "Product ID / SKU is required." }, 400);

      const target = await db
        .prepare("SELECT * FROM products WHERE CAST(id AS TEXT) = ? OR product_code = ? OR UPPER(TRIM(sku)) = UPPER(TRIM(?)) LIMIT 1")
        .bind(rawId, rawId, rawId)
        .first();
      if (!target) return json({ success: false, error: `Product not found for ID: ${rawId}` }, 404);

      if (body.increment_view) {
        await db.prepare("UPDATE products SET view_count = COALESCE(view_count, 0) + 1 WHERE id = ?").bind(target.id).run();
        return json({ success: true, message: "View counted." });
      }

      if (body.sku) {
        const newSku = String(body.sku).trim().toUpperCase();
        const dup = await db
          .prepare("SELECT id FROM products WHERE UPPER(TRIM(sku)) = ? AND id != ?")
          .bind(newSku, target.id)
          .first();
        if (dup) return json({ success: false, error: "SKU already exists." }, 409);
      }

      // Direct numeric conversion for Retail & Wholesale prices (preserves explicit BDT values when USD is 0)
      if (body.retail_min_price !== undefined) {
        const rVal = Number(parseFloat(body.retail_min_price) || 0);
        body.retail_min_price = rVal;
        body.retail_max_price = rVal;
        if (rVal > 0 || body.retail_min_price_bdt === undefined) {
          body.retail_min_price_bdt = Math.round(rVal * BDT_RATE);
          body.retail_max_price_bdt = Math.round(rVal * BDT_RATE);
        }
      }
      if (body.wholesale_min_price !== undefined) {
        const w1Val = Number(parseFloat(body.wholesale_min_price) || 0);
        body.wholesale_min_price = w1Val;
        if (w1Val > 0 || body.wholesale_min_price_bdt === undefined) {
          body.wholesale_min_price_bdt = Math.round(w1Val * BDT_RATE);
        }
      }
      if (body.wholesale_max_price !== undefined) {
        const w2Val = Number(parseFloat(body.wholesale_max_price) || 0);
        body.wholesale_max_price = w2Val;
        if (w2Val > 0 || body.wholesale_max_price_bdt === undefined) {
          body.wholesale_max_price_bdt = Math.round(w2Val * BDT_RATE);
        }
      }

      const allowedFields = [
        "sku", "title", "upload_mode", "category", "item_type", "currency", "retail_qty",
        "seller_email", "brand_name", "seller_logo",
        "retail_min_price", "retail_max_price", "retail_min_price_bdt", "retail_max_price_bdt",
        "wholesale_min_price", "wholesale_max_price", "wholesale_min_price_bdt", "wholesale_max_price_bdt",
        "stock", "moq", "wholesale_tier2_qty", "discount_rate", "image_url", "images_json", "variants_sku_json",
        "video_url", "videos_json", "youtube_url", "youtube_shorts_url", "youtube_embed_url", "youtube_embed_html",
        "youtube_video_type", "youtube_source_type", "youtube_video", "youtube_live", "facebook_live",
        "target_country", "allow_custom_note", "chat_with_seller", "description",
      ];

      const setParts = [];
      const values = [];

      for (const field of allowedFields) {
        if (body[field] === undefined) continue;
        let val = body[field];
        if (field === "sku" && val !== null) val = String(val).trim().toUpperCase();
        if (field === "upload_mode" && val !== null) val = String(val).trim().toLowerCase();
        if (field === "title" && val !== null) val = String(val).trim().slice(0, 250);
        if ((field === "images_json" || field === "videos_json" || field === "variants_sku_json") && val !== null && typeof val !== "string") {
          val = JSON.stringify(val);
        }
        if (field === "allow_custom_note" || field === "chat_with_seller") val = val ? 1 : 0;
        if (field === "stock" || field === "moq" || field === "wholesale_tier2_qty" || field === "retail_qty") val = parseInt(val) || 0;
        setParts.push(`${field} = ?`);
        values.push(val);
      }

      if (setParts.length === 0) return json({ success: false, error: "No fields to update." }, 400);
      values.push(target.id);

      const result = await db
        .prepare(`UPDATE products SET ${setParts.join(", ")} WHERE id = ?`)
        .bind(...values)
        .run();

      const updatedRow = await db.prepare("SELECT * FROM products WHERE id = ?").bind(target.id).first();

      return json({
        success: true,
        message: "Product updated successfully!",
        changes: result.meta?.changes ?? 0,
        data: enrichProductData(updatedRow),
      });
    }

    if (request.method === "DELETE") {
      const deleteId = String(url.searchParams.get("id") || url.searchParams.get("sku") || url.pathname.split("/").pop() || "").replace(/_v\d+$/, "");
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
