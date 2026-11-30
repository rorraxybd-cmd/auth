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

  // Ensure optional columns exist safely in D1
  for (const col of [
    "videos_json TEXT",
    "wholesale_tier2_qty INTEGER DEFAULT 300",
    "brand_name TEXT",
    "seller_logo TEXT",
    "view_count INTEGER DEFAULT 0"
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

  function formatRange(min, max, symbol, isBdt = false) {
    const minVal = isBdt ? Math.round(min) : Number(min.toFixed(2));
    const maxVal = isBdt ? Math.round(max) : Number(max.toFixed(2));
    const fmt = (n) => (isBdt ? n.toLocaleString("en-US") : n.toString());
    if (minVal <= 0 && maxVal <= 0) return `${symbol}0`;
    if (maxVal <= minVal || maxVal === 0) return `${symbol}${fmt(minVal)}`;
    return `${symbol}${fmt(minVal)} – ${symbol}${fmt(maxVal)}`;
  }

  function extractAllVideos(row) {
    const list = [];
    const pushClean = (val) => {
      const s = String(val || "").trim();
      if (s && /^https?:\/\//i.test(s) && !list.includes(s)) list.push(s);
    };
    pushClean(row.video_url);
    pushClean(row.youtube_video);
    if (row.videos_json) {
      try {
        const parsed = typeof row.videos_json === "string" ? JSON.parse(row.videos_json) : row.videos_json;
        if (Array.isArray(parsed)) parsed.forEach(pushClean);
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
    const affMultiplier = affRate / 100;
    const platMultiplier = platRate / 100;

    const rMinUsd = parseFloat(row.retail_min_price) || 0;
    const rMaxUsd = Math.max(parseFloat(row.retail_max_price) || 0, rMinUsd);
    const rMinBdt =
      row.retail_min_price_bdt != null && row.retail_min_price_bdt !== ""
        ? Math.round(parseFloat(row.retail_min_price_bdt))
        : Math.round(rMinUsd * BDT_RATE);
    const rMaxBdt =
      row.retail_max_price_bdt != null && row.retail_max_price_bdt !== ""
        ? Math.round(parseFloat(row.retail_max_price_bdt))
        : Math.round(rMaxUsd * BDT_RATE);

    const wMinUsd = parseFloat(row.wholesale_min_price) || 0;
    const wMaxUsd = Math.max(parseFloat(row.wholesale_max_price) || 0, wMinUsd);
    const wMinBdt =
      row.wholesale_min_price_bdt != null && row.wholesale_min_price_bdt !== ""
        ? Math.round(parseFloat(row.wholesale_min_price_bdt))
        : Math.round(wMinUsd * BDT_RATE);
    const wMaxBdt =
      row.wholesale_max_price_bdt != null && row.wholesale_max_price_bdt !== ""
        ? Math.round(parseFloat(row.wholesale_max_price_bdt))
        : Math.round(wMaxUsd * BDT_RATE);

    const videosList = extractAllVideos(row);

    return {
      ...row,
      video_url: videosList[0] || row.video_url || null,
      videos_list: videosList,
      platform_commission_rate: platRate,
      affiliate_commission_rate: affRate,
      total_commission_rate: totalRate,
      retail_min_price: rMinUsd,
      retail_max_price: rMaxUsd,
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
      wholesale_min_price: wMinUsd,
      wholesale_max_price: wMaxUsd,
      wholesale_min_price_bdt: wMinBdt,
      wholesale_max_price_bdt: wMaxBdt,
      wholesale_range_usd: formatRange(wMinUsd, wMaxUsd, "$", false),
      wholesale_range_bdt: formatRange(wMinBdt, wMaxBdt, "৳", true),
      seller_net_wholesale_usd: formatRange(wMinUsd * netMultiplier, wMaxUsd * netMultiplier, "$", false),
      seller_net_wholesale_bdt: formatRange(wMinBdt * netMultiplier, wMaxBdt * netMultiplier, "৳", true),
      affiliate_earn_wholesale_usd: formatRange(wMinUsd * affMultiplier, wMaxUsd * affMultiplier, "$", false),
      affiliate_earn_wholesale_bdt: formatRange(wMinBdt * affMultiplier, wMaxBdt * affMultiplier, "৳", true),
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
        // Expand multiple uploaded videos into distinct playable entries if present
        if (vids.length > 1 && !productCode && !sku) {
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

      const rMin = parseFloat(body.retail_min_price) || 0;
      const rMax = Math.max(parseFloat(body.retail_max_price) || 0, rMin);
      const wMin = parseFloat(body.wholesale_min_price) || 0;
      const wMax = Math.max(parseFloat(body.wholesale_max_price) || 0, wMin);

      const rMinBdt = body.retail_min_price_bdt != null ? parseFloat(body.retail_min_price_bdt) : Math.round(rMin * BDT_RATE);
      const rMaxBdt = body.retail_max_price_bdt != null ? parseFloat(body.retail_max_price_bdt) : Math.round(rMax * BDT_RATE);
      const wMinBdt = body.wholesale_min_price_bdt != null ? parseFloat(body.wholesale_min_price_bdt) : Math.round(wMin * BDT_RATE);
      const wMaxBdt = body.wholesale_max_price_bdt != null ? parseFloat(body.wholesale_max_price_bdt) : Math.round(wMax * BDT_RATE);

      const videosArr = Array.isArray(body.videos_json)
        ? body.videos_json
        : typeof body.videos_json === "string" && body.videos_json.trim()
        ? JSON.parse(body.videos_json)
        : body.video_url
        ? [body.video_url]
        : [];
      const primaryVideo = body.video_url || videosArr[0] || null;

      const insertQuery = `
        INSERT INTO products (
          seller_id, seller_email, brand_name, seller_logo, product_code, sku, title, upload_mode, category,
          retail_min_price, retail_max_price, retail_min_price_bdt, retail_max_price_bdt,
          wholesale_min_price, wholesale_max_price, wholesale_min_price_bdt, wholesale_max_price_bdt,
          platform_commission_rate, affiliate_commission_rate, total_commission_rate,
          stock, moq, wholesale_tier2_qty, discount_rate, image_url, images_json, variants_sku_json,
          video_url, videos_json, youtube_video, youtube_live, facebook_live,
          target_country, allow_custom_note, chat_with_seller, description, like_count, view_count, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, datetime('now'))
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
          body.upload_mode || "both",
          body.category || null,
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
        platform_commission_rate: PLATFORM_FEE_RATE,
        affiliate_commission_rate: AFFILIATE_FEE_RATE,
        total_commission_rate: TOTAL_COMMISSION_RATE,
        bdt_rate: BDT_RATE,
      });
    }

    if (request.method === "PUT") {
      const body = await request.json();
      const rawId = String(body.parent_product_id || body.id || url.searchParams.get("id") || body.product_code || body.sku || "").replace(/_v\d+$/, "");
      if (!rawId) return json({ success: false, error: "Product ID / SKU is required." }, 400);

      const target = await db
        .prepare("SELECT id, sku FROM products WHERE id = ? OR product_code = ? OR UPPER(TRIM(sku)) = UPPER(TRIM(?)) LIMIT 1")
        .bind(rawId, rawId, rawId)
        .first();
      if (!target) return json({ success: false, error: "Product not found." }, 404);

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

      const allowedFields = [
        "sku", "title", "upload_mode", "category", "seller_email", "brand_name", "seller_logo",
        "retail_min_price", "retail_max_price", "retail_min_price_bdt", "retail_max_price_bdt",
        "wholesale_min_price", "wholesale_max_price", "wholesale_min_price_bdt", "wholesale_max_price_bdt",
        "stock", "moq", "wholesale_tier2_qty", "discount_rate", "image_url", "images_json", "variants_sku_json",
        "video_url", "videos_json", "youtube_video", "youtube_live", "facebook_live",
        "target_country", "allow_custom_note", "chat_with_seller", "description",
      ];

      const setParts = [];
      const values = [];

      for (const field of allowedFields) {
        if (body[field] === undefined) continue;
        let val = body[field];
        if (field === "sku" && val !== null) val = String(val).trim().toUpperCase();
        if (field === "title" && val !== null) val = String(val).trim().slice(0, 250);
        if ((field === "images_json" || field === "videos_json" || field === "variants_sku_json") && val !== null && typeof val !== "string") {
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
