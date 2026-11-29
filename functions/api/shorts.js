export async function onRequest(context) {
  const { request, env } = context;

  const corsHeaders = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  };

  if (request.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const db = env.retail;

    if (!db) {
      return new Response(
        JSON.stringify({
          success: false,
          error: "D1 Database 'retail' is not bound.",
        }),
        {
          status: 500,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        }
      );
    }

    // স্বয়ংক্রিয়ভাবে প্রয়োজনীয় কলামগুলো (description, image_url, category) চেক ও যুক্ত করা
    const ensureNewsColumns = async () => {
      const columnsToAdd = [
        "ALTER TABLE shorts_videos ADD COLUMN description TEXT DEFAULT ''",
        "ALTER TABLE shorts_videos ADD COLUMN image_url TEXT DEFAULT ''",
        "ALTER TABLE shorts_videos ADD COLUMN category TEXT DEFAULT 'Important Info'"
      ];
      for (const sql of columnsToAdd) {
        try {
          await db.prepare(sql).run();
        } catch (_) {
          // কলাম আগে থেকেই থাকলে ইগনোর করবে
        }
      }
    };

    await ensureNewsColumns();

    if (request.method === "GET") {
      const { results } = await db
        .prepare(
          `SELECT 
            id, 
            title, 
            description, 
            image_url, 
            video_url, 
            thumbnail_url, 
            category, 
            is_long, 
            views, 
            likes, 
            created_at 
          FROM shorts_videos 
          ORDER BY created_at DESC LIMIT 50`
        )
        .all();

      return new Response(
        JSON.stringify({
          success: true,
          shorts: results || [],
        }),
        {
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        }
      );
    }

    if (request.method === "POST") {
      const body = await request.json();
      const {
        title = "",
        description = "",
        image_url = "",
        video_url = "",
        thumbnail_url = "",
        category = "Important Info",
        is_long = false,
      } = body;

      if (!title.trim()) {
        return new Response(
          JSON.stringify({
            success: false,
            error: "Title is required.",
          }),
          {
            status: 400,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          }
        );
      }

      // Cloudinary বা সাধারণ ইমেজ ও ভিডিও URL পরিষ্কারভাবে আলাদা রাখা
      const cleanImage = (image_url || thumbnail_url || "").trim();
      const cleanVideo = (video_url || "").trim();
      const finalThumb = (thumbnail_url || cleanImage).trim();

      const insertResult = await db
        .prepare(
          `INSERT INTO shorts_videos 
            (title, description, image_url, video_url, thumbnail_url, category, is_long, created_at) 
           VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))`
        )
        .bind(
          title.trim(),
          description.trim(),
          cleanImage,
          cleanVideo,
          finalThumb,
          category.trim(),
          is_long || cleanVideo ? 1 : 0
        )
        .run();

      return new Response(
        JSON.stringify({
          success: true,
          id: insertResult?.meta?.last_row_id || null,
          message: "News & media saved to retail database successfully!",
        }),
        {
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        }
      );
    }

    return new Response(
      JSON.stringify({
        success: false,
        error: "Method not allowed",
      }),
      {
        status: 405,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  } catch (err) {
    return new Response(
      JSON.stringify({
        success: false,
        error: err.message,
      }),
      {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  }
}
