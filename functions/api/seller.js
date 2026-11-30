export async function onRequest(context) {
  const { request, env } = context;
  const url = new URL(request.url);

  const corsHeaders = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  };

  if (request.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  const db = env.retail || env.DB;
  if (!db) {
    return new Response(
      JSON.stringify({ success: false, error: "Database binding not found" }),
      {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  }

  try {
    const pathname = url.pathname;

    // 1. Send Magic Link / Verification Token
    if (pathname.includes("/send-magic-link")) {
      if (request.method !== "POST") {
        return new Response(
          JSON.stringify({ error: "Method not allowed" }),
          {
            status: 405,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          }
        );
      }

      const bodyData = await request.json().catch(() => ({}));
      const email = (bodyData.email || "").toLowerCase().trim();
      const mobile_number = bodyData.mobile_number || "";

      if (!email) {
        return new Response(
          JSON.stringify({ error: "Email required" }),
          {
            status: 400,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          }
        );
      }

      const existingSeller = await db.prepare("SELECT * FROM sellers WHERE email = ?").bind(email).first();

      const emailPrefix = email.split('@')[0].replace(/[^a-z0-9]/g, '').substring(0, 6);
      const randomSuffix = Math.random().toString(36).substring(2, 8);
      const uniqueSellerId = existingSeller?.seller_id || `rorraxy-${emailPrefix}-${randomSuffix}`;

      const token = crypto.randomUUID();
      const expiresAt = Date.now() + 300 * 1000;
      const clientIp = request.headers.get("cf-connecting-ip") || request.headers.get("x-forwarded-for") || "Unknown";
      const ipCountry = request.headers.get("cf-ipcountry") || "BD";
      const userAgent = request.headers.get("user-agent") || "Unknown";

      const sqlMagic = `
        INSERT INTO sellers (
          seller_id, email, mobile_number, verification_token, token_expires_at, last_ip, ip_country, user_agent, is_verified, admin_approval_status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 'pending')
        ON CONFLICT(email) DO UPDATE SET
          verification_token = excluded.verification_token,
          token_expires_at = excluded.token_expires_at,
          mobile_number = COALESCE(NULLIF(excluded.mobile_number, ''), sellers.mobile_number),
          last_ip = excluded.last_ip,
          ip_country = excluded.ip_country,
          user_agent = excluded.user_agent
      `;

      await db.prepare(sqlMagic).bind(uniqueSellerId, email, mobile_number, token, expiresAt, clientIp, ipCountry, userAgent).run();

      const magicLink = `https://${url.hostname}/api/seller/verify-magic?token=${token}`;
      const isProfileComplete = Boolean(existingSeller && existingSeller.brand_name && existingSeller.full_name);

      return new Response(
        JSON.stringify({
          success: true,
          message: "Verification token generated successfully",
          magicLink: magicLink,
          seller_id: uniqueSellerId,
          isProfileComplete: isProfileComplete
        }),
        {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        }
      );
    }

    // 2. Verify Magic Token
    if (pathname.includes("/verify-magic")) {
      const token = (url.searchParams.get("token") || "").trim();
      if (!token) {
        return new Response(
          JSON.stringify({ success: false, error: "Verification token missing" }),
          { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }
      const seller = await db
        .prepare("SELECT * FROM sellers WHERE verification_token = ?")
        .bind(token)
        .first();
      if (!seller) {
        return new Response(
          JSON.stringify({ success: false, error: "Invalid or expired token" }),
          { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }
      if (seller.token_expires_at && Number(seller.token_expires_at) < Date.now()) {
        return new Response(
          JSON.stringify({ success: false, error: "Verification token expired" }),
          { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }
      await db
        .prepare("UPDATE sellers SET is_verified = 1, verified_at = datetime('now') WHERE id = ?")
        .bind(seller.id)
        .run();
      return new Response(
        JSON.stringify({ success: true, message: "Seller verified!", seller_id: seller.seller_id }),
        { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // 3. Admin Approval Status Update Helper
    const handleAdminStatusUpdate = async (bodyData) => {
      const email = (bodyData.email || "").toLowerCase().trim();
      const sellerId = (bodyData.seller_id || "").trim();
      const rawStatus = (bodyData.status || "pending").toLowerCase().trim();
      const allowedStatuses = ["pending", "approved", "rejected"];
      const newStatus = allowedStatuses.includes(rawStatus) ? rawStatus : "pending";
      const verifiedFlag = newStatus === "approved" ? 1 : 0;

      if (!email && !sellerId) {
        return new Response(JSON.stringify({ success: false, error: "Email or Seller ID required" }), {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" }
        });
      }

      let updateRes;
      if (email) {
        updateRes = await db
          .prepare("UPDATE sellers SET admin_approval_status = ?, is_verified = ? WHERE LOWER(TRIM(email)) = ?")
          .bind(newStatus, verifiedFlag, email)
          .run();
      } else {
        updateRes = await db
          .prepare("UPDATE sellers SET admin_approval_status = ?, is_verified = ? WHERE TRIM(seller_id) = ?")
          .bind(newStatus, verifiedFlag, sellerId)
          .run();
      }

      const updatedRow = email
        ? await db.prepare("SELECT seller_id, email, admin_approval_status, is_verified FROM sellers WHERE LOWER(TRIM(email)) = ?").bind(email).first()
        : await db.prepare("SELECT seller_id, email, admin_approval_status, is_verified FROM sellers WHERE TRIM(seller_id) = ?").bind(sellerId).first();

      if (!updatedRow) {
        return new Response(JSON.stringify({ success: false, error: "Seller record not found" }), {
          status: 404,
          headers: { ...corsHeaders, "Content-Type": "application/json" }
        });
      }

      return new Response(
        JSON.stringify({
          success: true,
          message: `Seller status updated to ${newStatus}`,
          seller_id: updatedRow.seller_id,
          email: updatedRow.email,
          admin_approval_status: updatedRow.admin_approval_status,
          is_verified: updatedRow.is_verified,
          changes: updateRes?.meta?.changes ?? 1
        }),
        { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    };

    if (pathname.includes("/update-status")) {
      if (request.method !== "POST") {
        return new Response(JSON.stringify({ error: "Method not allowed" }), {
          status: 405,
          headers: { ...corsHeaders, "Content-Type": "application/json" }
        });
      }
      const bodyData = await request.json().catch(() => ({}));
      return handleAdminStatusUpdate(bodyData);
    }

    // 4. Seller Subscriptions (Subscribe / Unsubscribe)
    if (pathname.includes("/subscribe")) {
      if (request.method !== "POST") {
        return new Response(
          JSON.stringify({ success: false, error: "Method not allowed" }),
          { status: 405, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }

      const bodyData = await request.json().catch(() => ({}));
      const sellerId = (bodyData.seller_id || "").trim();
      const subscriberKey = (bodyData.subscriber_key || bodyData.buyer_email || bodyData.buyer_phone || "guest_user").toString().trim();
      const action = (bodyData.action || "toggle").toString().toLowerCase().trim();

      if (!sellerId) {
        return new Response(
          JSON.stringify({ success: false, error: "seller_id required" }),
          { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }

      const existingSub = await db
        .prepare("SELECT id FROM seller_subscriptions WHERE seller_id = ? AND subscriber_key = ?")
        .bind(sellerId, subscriberKey)
        .first();

      let subscribed = false;

      if (action === "subscribe" || (action === "toggle" && !existingSub)) {
        if (!existingSub) {
          await db
            .prepare("INSERT INTO seller_subscriptions (seller_id, subscriber_key, created_at) VALUES (?, ?, datetime('now'))")
            .bind(sellerId, subscriberKey)
            .run();
        }
        subscribed = true;
      } else if (action === "unsubscribe" || (action === "toggle" && existingSub)) {
        await db
          .prepare("DELETE FROM seller_subscriptions WHERE seller_id = ? AND subscriber_key = ?")
          .bind(sellerId, subscriberKey)
          .run();
        subscribed = false;
      }

      const countRow = await db
        .prepare("SELECT COUNT(*) as total FROM seller_subscriptions WHERE seller_id = ?")
        .bind(sellerId)
        .first();

      return new Response(
        JSON.stringify({
          success: true,
          seller_id: sellerId,
          subscribed,
          subscribers_count: countRow?.total || 0
        }),
        { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // 5. Save or Update Seller Profile (or handle action=update-status)
    if (request.method === "POST") {
      const data = await request.json().catch(() => ({}));

      if (data.action === "update-status" || data.action === "approve" || data.action === "reject") {
        const inferredStatus = data.action === "approve" ? "approved" : (data.action === "reject" ? "rejected" : data.status);
        return handleAdminStatusUpdate({
          email: data.email,
          seller_id: data.seller_id,
          status: inferredStatus
        });
      }

      const email = (data.email || "").toLowerCase().trim();
      const sellerId = (data.seller_id || "").trim();
      const mobileNumber = data.mobile_number || data.phone || "";
      const clientIp = request.headers.get("cf-connecting-ip") || "Unknown";
      const country = request.headers.get("cf-ipcountry") || data.country || "Bangladesh";
      const userAgent = request.headers.get("user-agent") || "Unknown";
      const now = new Date().toISOString();

      if (!email) {
        return new Response(
          JSON.stringify({ success: false, error: "Email required" }),
          {
            status: 400,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          }
        );
      }

      const existing = await db
        .prepare("SELECT admin_approval_status, seller_id FROM sellers WHERE LOWER(TRIM(email)) = ?")
        .bind(email)
        .first();
      const emailPrefix = email.split('@')[0].replace(/[^a-z0-9]/g, '').substring(0, 6) || 'seller';
      const fallbackSellerId = `rorraxy-${emailPrefix}-${Math.random().toString(36).substring(2, 8)}`;
      const finalSellerId = existing?.seller_id || (sellerId && sellerId.startsWith('rorraxy-') ? sellerId : fallbackSellerId);
      const preservedStatus = existing?.admin_approval_status === 'approved' ? 'approved' : 'pending';

      const sqlUpsert = `
        INSERT INTO sellers (
          seller_id, email, mobile_number, brand_name, full_name, business_desc,
          whatsapp, emergency_phone, country, full_address, doc_type, doc_number,
          trade_license, logo_url, is_verified, admin_approval_status, last_ip, ip_country, user_agent, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, COALESCE((SELECT created_at FROM sellers WHERE email = ?), ?))
        ON CONFLICT(email) DO UPDATE SET
          seller_id = COALESCE(NULLIF(sellers.seller_id, ''), excluded.seller_id),
          mobile_number = COALESCE(NULLIF(excluded.mobile_number, ''), sellers.mobile_number),
          brand_name = excluded.brand_name,
          full_name = excluded.full_name,
          business_desc = excluded.business_desc,
          whatsapp = excluded.whatsapp,
          emergency_phone = excluded.emergency_phone,
          country = excluded.country,
          full_address = excluded.full_address,
          doc_type = excluded.doc_type,
          doc_number = excluded.doc_number,
          trade_license = excluded.trade_license,
          logo_url = COALESCE(NULLIF(excluded.logo_url, ''), sellers.logo_url),
          last_ip = excluded.last_ip,
          ip_country = excluded.ip_country,
          user_agent = excluded.user_agent
      `;

      await db.prepare(sqlUpsert).bind(
        finalSellerId,
        email,
        mobileNumber,
        data.brand_name || "",
        data.full_name || "",
        data.business_desc || "",
        data.whatsapp || "",
        data.emergency_phone || "",
        country,
        data.full_address || "",
        data.doc_type || "NID",
        data.doc_number || "",
        data.trade_license || "N/A",
        data.logo_url || "",
        preservedStatus,
        clientIp,
        country,
        userAgent,
        email,
        now
      ).run();

      const sellerRecord = await db.prepare("SELECT id, seller_id, email, admin_approval_status FROM sellers WHERE email = ?").bind(email).first();

      return new Response(
        JSON.stringify({
          success: true,
          message: "Seller data saved successfully",
          seller_id: sellerRecord ? sellerRecord.seller_id : finalSellerId,
          email: email,
          admin_approval_status: sellerRecord ? sellerRecord.admin_approval_status : preservedStatus
        }),
        {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        }
      );
    }

    // 6. Fetch Seller Profile & Subscriber Count
    if (request.method === "GET") {
      const email = (url.searchParams.get("email") || "").trim().toLowerCase();
      const sellerId = (url.searchParams.get("seller_id") || "").trim();
      const phone = (url.searchParams.get("phone") || "").trim();

      if (email && phone) {
        const cleanPhone = phone.replace(/[^0-9]/g, "");
        const seller = await db
          .prepare("SELECT * FROM sellers WHERE LOWER(TRIM(email)) = ? OR (? != '' AND (REPLACE(REPLACE(COALESCE(mobile_number, ''), '+', ''), ' ', '') = ? OR REPLACE(REPLACE(COALESCE(whatsapp, ''), '+', ''), ' ', '') = ?))")
          .bind(email, cleanPhone, cleanPhone, cleanPhone)
          .all();

        return new Response(
          JSON.stringify({ success: true, data: seller.results || [] }),
          {
            status: 200,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          }
        );
      }

      if (email) {
        const seller = await db.prepare("SELECT * FROM sellers WHERE LOWER(TRIM(email)) = ?").bind(email).all();

        return new Response(
          JSON.stringify({ success: true, data: seller.results || [] }),
          {
            status: 200,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          }
        );
      }

      if (sellerId) {
        const sellerById = await db.prepare("SELECT * FROM sellers WHERE TRIM(seller_id) = ?").bind(sellerId).all();
        const subCountRow = await db
          .prepare("SELECT COUNT(*) as total FROM seller_subscriptions WHERE seller_id = ?")
          .bind(sellerId)
          .first();

        return new Response(
          JSON.stringify({
            success: true,
            data: sellerById.results || [],
            subscribers_count: subCountRow?.total || 0
          }),
          {
            status: 200,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          }
        );
      }

      const allSellers = await db.prepare("SELECT * FROM sellers ORDER BY created_at DESC").all();
      return new Response(
        JSON.stringify({ success: true, data: allSellers.results || [] }),
        {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        }
      );
    }

    return new Response(
      JSON.stringify({ message: "Seller API Active" }),
      { status: 200, headers: corsHeaders }
    );
  } catch (err) {
    return new Response(
      JSON.stringify({ success: false, error: err.message }),
      {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  }
}
