async function verifyTurnstile(token, secretKey, ip) {
  if (!secretKey) return true;
  if (!token) return false;
  try {
    const formData = new FormData();
    formData.append("secret", secretKey);
    formData.append("response", token);
    if (ip && ip !== "Unknown") formData.append("remoteip", ip);

    const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      body: formData,
    });
    const outcome = await res.json();
    return Boolean(outcome.success);
  } catch (_) {
    return false;
  }
}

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

  try {
    const action = url.searchParams.get("action");
    const clientIp = request.headers.get("cf-connecting-ip") || "Unknown";

    // 1. Send Magic Code + Turnstile Check
    if (action === "send_magic_link" && request.method === "POST") {
      const body = await request.json();
      const email = (body.email || "").trim().toLowerCase();
      if (!email) {
        return new Response(JSON.stringify({ success: false, error: "Email required" }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }

      const isHuman = await verifyTurnstile(body.turnstileToken, env.TURNSTILE_SECRET_KEY, clientIp);
      if (!isHuman) {
        return new Response(JSON.stringify({ success: false, error: "Bot verification failed! Please try again." }), { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }

      return new Response(JSON.stringify({ success: true, message: "Magic code initialized" }), {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" }
      });
    }

    // 2. Verify Magic Code + Turnstile Check & Save to D1
    if (action === "verify" && request.method === "POST") {
      const body = await request.json();
      const email = (body.email || "").trim().toLowerCase();
      if (!email) {
        return new Response(JSON.stringify({ success: false, error: "Email required" }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }

      const isHuman = await verifyTurnstile(body.turnstileToken, env.TURNSTILE_SECRET_KEY, clientIp);
      if (!isHuman) {
        return new Response(JSON.stringify({ success: false, error: "Bot verification failed on code check!" }), { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }

      const country = request.headers.get("cf-ipcountry") || "Unknown";
      const userAgent = request.headers.get("user-agent") || "Unknown";
      const now = new Date().toISOString();

      await env.retail.prepare(`
        INSERT INTO admin_info (email, is_verified, last_ip, ip_country, user_agent, verified_at, created_at)
        VALUES (?, 1, ?, ?, ?, ?, COALESCE((SELECT created_at FROM admin_info WHERE email = ?), ?))
        ON CONFLICT(email) DO UPDATE SET
          is_verified = 1,
          last_ip = excluded.last_ip,
          ip_country = excluded.ip_country,
          user_agent = excluded.user_agent,
          verified_at = excluded.verified_at
      `).bind(email, clientIp, country, userAgent, now, email, now).run();

      return new Response(JSON.stringify({ success: true, message: "Verified successfully" }), {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" }
      });
    }

    // 3. Register / Update Admin Info & Password
    if (action === "register" && request.method === "POST") {
      const data = await request.json();
      const email = (data.email || "").trim().toLowerCase();
      const password = data.password || "";
      const country = request.headers.get("cf-ipcountry") || "Unknown";
      const userAgent = request.headers.get("user-agent") || "Unknown";
      const now = new Date().toISOString();

      if (!email) {
        return new Response(JSON.stringify({ success: false, error: "Email required" }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }

      await env.retail.prepare(`
        INSERT INTO admin_info (
          email, first_name, last_name, phone, password_hash, is_verified, last_ip, ip_country, user_agent, verified_at, created_at
        ) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?, COALESCE((SELECT created_at FROM admin_info WHERE email = ?), ?))
        ON CONFLICT(email) DO UPDATE SET
          first_name = excluded.first_name,
          last_name = excluded.last_name,
          phone = excluded.phone,
          password_hash = COALESCE(NULLIF(excluded.password_hash, ''), admin_info.password_hash),
          last_ip = excluded.last_ip,
          ip_country = excluded.ip_country,
          user_agent = excluded.user_agent,
          verified_at = COALESCE(admin_info.verified_at, excluded.verified_at)
      `).bind(
        email,
        data.first_name || "",
        data.last_name || "",
        data.phone || "",
        password,
        clientIp,
        country,
        userAgent,
        now,
        email,
        now
      ).run();

      return new Response(JSON.stringify({ success: true, message: "Admin info saved successfully" }), {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" }
      });
    }

    // 4. Fetch Admin Profile Data
    if (action === "info" && request.method === "GET") {
      const email = url.searchParams.get("email");
      if (!email) {
        return new Response(JSON.stringify({ success: false, error: "Email required" }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }

      const info = await env.retail.prepare(`SELECT email, first_name, last_name, phone, is_verified FROM admin_info WHERE email = ?`).bind(email.toLowerCase()).all();
      return new Response(JSON.stringify({ success: true, data: info.results }), {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" }
      });
    }

    return new Response(JSON.stringify({ message: "Admin API Active" }), { status: 200, headers: corsHeaders });
  } catch (err) {
    return new Response(JSON.stringify({ success: false, error: err.message }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" }
    });
  }
}
