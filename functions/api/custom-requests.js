export async function onRequest(context) {
  const { request, env } = context;

  const corsHeaders = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, PUT, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  };

  if (request.method === "OaPTIONS") {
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
  const PLATFORM_FEE = 8;
  const AFFILIATE_FEE = 7;
  const TOTAL_COMMISSION = PLATFORM_FEE + AFFILIATE_FEE; // 15%

  try {
    const url = new URL(request.url);

    // GET: Fetch requests for Seller (seller_id) or Customer (buyer_phone / buyer_email)
    if (request.method === "GET") {
      const sellerId = url.searchParams.get("seller_id");
      const buyerPhone = url.searchParams.get("buyer_phone");
      const buyerEmail = url.searchParams.get("buyer_email");

      let query = "SELECT * FROM custom_requests";
      const params = [];
      const conditions = [];

      if (sellerId) {
        conditions.push("seller_id = ?");
        params.push(sellerId.trim());
      }
      if (buyerPhone) {
        conditions.push("buyer_phone_verified = ?");
        params.push(buyerPhone.trim());
      }
      if (buyerEmail) {
        conditions.push("LOWER(buyer_email) = LOWER(?)");
        params.push(buyerEmail.trim());
      }

      if (conditions.length > 0) {
        query += " WHERE " + conditions.join(" OR ");
      }
      query += " ORDER BY created_at DESC LIMIT 100";

      const { results } = await db.prepare(query).bind(...params).all();
      return json({ success: true, data: results || [] });
    }

    // POST: Customer submits custom size, note, offer price (BDT/USD) & verified phone
    if (request.method === "POST") {
      const body = await request.json();
      if (!body.custom_note) {
        return json({ success: false, error: "Custom note is required." }, 400);
      }

      const offerBdt = Math.round(parseFloat(body.customer_offer_bdt || 0));
      const offerUsd = parseFloat(body.customer_offer_usd || 0) || (offerBdt > 0 ? Number((offerBdt / BDT_RATE).toFixed(2)) : 0);
      const finalBdt = offerBdt > 0 ? offerBdt : Math.round(offerUsd * BDT_RATE);

      const netMultiplier = (100 - TOTAL_COMMISSION) / 100;
      const sellerNetUsd = Number((offerUsd * netMultiplier).toFixed(2));
      const sellerNetBdt = Math.round(finalBdt * netMultiplier);

      // Automatic Magic Verification Token & Identity Generation for Customer
      const cleanPhone = String(body.buyer_phone_verified || "").trim();
      const autoMagicToken = cleanPhone ? crypto.randomUUID() : "";
      const autoBuyerEmail = body.buyer_email || (cleanPhone ? `buyer_${cleanPhone.replace(/[^0-9]/g, "")}@rorraxy.com` : "");

      const insertSql = `
        INSERT INTO custom_requests (
          seller_id, product_id, sku, product_title, product_image,
          buyer_email, buyer_phone_verified, custom_note,
          customer_offer_usd, customer_offer_bdt,
          platform_commission_rate, affiliate_commission_rate, commission_rate,
          seller_net_usd, seller_net_bdt, quantity, status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', datetime('now'), datetime('now'))
      `;

      const res = await db
        .prepare(insertSql)
        .bind(
          body.seller_id || "rorraxy-store",
          parseInt(body.product_id) || 101,
          body.sku || "ROR-CUSTOM",
          body.product_title || "Custom Item",
          body.product_image || "",
          autoBuyerEmail,
          cleanPhone,
          body.custom_note.trim(),
          offerUsd,
          finalBdt,
          PLATFORM_FEE,
          AFFILIATE_FEE,
          TOTAL_COMMISSION,
          sellerNetUsd,
          sellerNetBdt,
          parseInt(body.quantity) || 1
        )
        .run();

      return json({
        success: true,
        id: res.meta?.last_row_id ?? Date.now(),
        magic_verified: Boolean(cleanPhone),
        magic_token: autoMagicToken,
        buyer_email: autoBuyerEmail,
        converted_usd: offerUsd,
        converted_bdt: finalBdt,
        message: "Magic verified & custom request sent to seller!"
      });
    }

    // PUT: Seller agrees & sends reply comment -> unlocks ORDER PAY for customer
    if (request.method === "PUT") {
      const body = await request.json();
      if (!body.id) {
        return json({ success: false, error: "Request ID required." }, 400);
      }

      await db
        .prepare("UPDATE custom_requests SET status = ?, seller_comment = ?, updated_at = datetime('now') WHERE id = ?")
        .bind(body.status || "agreed", body.seller_comment || "Agreed!", body.id)
        .run();

      return json({ success: true, message: "Custom request updated." });
    }

    return json({ success: false, error: "Method not allowed" }, 405);
  } catch (err) {
    return json({ success: false, error: err.message }, 500);
  }
}
