export async function onRequest(context) {
  const { request, env } = context;
  const cors = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Content-Type": "application/json"
  };

  if (request.method === "OPTIONS") return new Response(null, { headers: cors });

  const db = env.retail;
  if (!db) {
    return new Response(JSON.stringify({ success: false, error: "D1 database 'retail' not bound." }), { status: 500, headers: cors });
  }

  try {
    await db.prepare(`
      CREATE TABLE IF NOT EXISTS news (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        category TEXT NOT NULL DEFAULT 'General News',
        image_url TEXT DEFAULT '',
        video_url TEXT DEFAULT '',
        views INTEGER DEFAULT 0,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      )
    `).run();

    if (request.method === "GET") {
      const { results } = await db.prepare(
        "SELECT id, title, description, category, image_url, video_url, views, created_at FROM news ORDER BY id DESC LIMIT 100"
      ).all();
      return new Response(JSON.stringify({ success: true, news: results || [] }), { headers: cors });
    }

    if (request.method === "POST") {
      const body = await request.json();
      const title = String(body.title || "").trim();
      const description = String(body.description || "").trim();
      const rawCat = String(body.category || "").toLowerCase();
      const category = rawCat.includes("business") ? "Business" : "General News";
      const image_url = String(body.image_url || "").trim();
      const video_url = String(body.video_url || "").trim();

      if (!title || !description) {
        return new Response(JSON.stringify({ success: false, error: "Title and description are required." }), { status: 400, headers: cors });
      }

      const res = await db.prepare(
        "INSERT INTO news (title, description, category, image_url, video_url, created_at) VALUES (?, ?, ?, ?, ?, datetime('now'))"
      ).bind(title, description, category, image_url, video_url).run();

      return new Response(JSON.stringify({ success: true, id: res?.meta?.last_row_id || null }), { headers: cors });
    }

    if (request.method === "PUT") {
      const body = await request.json();
      const id = Number(body.id);
      const title = String(body.title || "").trim();
      const description = String(body.description || "").trim();
      const rawCat = String(body.category || "").toLowerCase();
      const category = rawCat.includes("business") ? "Business" : "General News";
      const image_url = String(body.image_url || "").trim();
      const video_url = String(body.video_url || "").trim();

      if (!id || !title || !description) {
        return new Response(JSON.stringify({ success: false, error: "Valid ID, title and description required." }), { status: 400, headers: cors });
      }

      await db.prepare(
        "UPDATE news SET title = ?, description = ?, category = ?, image_url = ?, video_url = ? WHERE id = ?"
      ).bind(title, description, category, image_url, video_url, id).run();

      return new Response(JSON.stringify({ success: true, id }), { headers: cors });
    }

    if (request.method === "DELETE") {
      const url = new URL(request.url);
      const id = Number(url.searchParams.get("id"));
      if (!id) {
        return new Response(JSON.stringify({ success: false, error: "News ID is required." }), { status: 400, headers: cors });
      }

      const existing = await db.prepare("SELECT image_url, video_url FROM news WHERE id = ?").bind(id).first();
      await db.prepare("DELETE FROM news WHERE id = ?").bind(id).run();

      // Remove associated media file from Cloudflare R2 if hosted there
      const deleteR2Asset = async (assetUrl, isVideo) => {
        if (!assetUrl) return;
        try {
          const parsed = new URL(assetUrl);
          const key = parsed.pathname.replace(/^\/+/, "");
          const bucket = isVideo ? (env.video || env.VIDEO || env.R2 || env.image) : (env.image || env.IMAGE || env.R2 || env.video);
          if (bucket && key) await bucket.delete(key);
        } catch (_) {}
      };

      if (existing) {
        await deleteR2Asset(existing.image_url, false);
        await deleteR2Asset(existing.video_url, true);
      }

      return new Response(JSON.stringify({ success: true }), { headers: cors });
    }

    return new Response(JSON.stringify({ success: false, error: "Method not allowed" }), { status: 405, headers: cors });
  } catch (err) {
    return new Response(JSON.stringify({ success: false, error: err.message }), { status: 500, headers: cors });
  }
}
