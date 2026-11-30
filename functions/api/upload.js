export async function onRequest(context) {
  const { request, env } = context;

  const corsHeaders = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-File-Name",
  };

  if (request.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  if (request.method !== "POST") {
    return new Response(JSON.stringify({ success: false, error: "Method not allowed" }), {
      status: 405,
      headers: { ...corsHeaders, "Content-Type": "application/json" }
    });
  }

  try {
    const url = new URL(request.url);
    const bucketType = url.searchParams.get("type") || "image";
    const folder = (url.searchParams.get("folder") || "").replace(/[^a-zA-Z0-9_\/-]/g, "").replace(/^\/+|\/+$/g, "");
    const targetBucket = bucketType === "video" ? env.video : env.image;

    if (!targetBucket) {
      return new Response(JSON.stringify({ success: false, error: `R2 Bucket for '${bucketType}' is not bound.` }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" }
      });
    }

    const originalName = request.headers.get("X-File-Name") || `file_${Date.now()}`;
    const cleanBase = `${Date.now()}_${originalName.replace(/[^a-zA-Z0-9_.-]/g, "_")}`;
    const objectKey = folder ? `${folder}/${cleanBase}` : cleanBase;
    const fileBuffer = await request.arrayBuffer();

    if (!fileBuffer || fileBuffer.byteLength === 0) {
      return new Response(JSON.stringify({ success: false, error: "No file uploaded or empty buffer" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" }
      });
    }

    // Enforce lightweight limits (Image <= 2MB, Video <= 15MB)
    const maxBytes = bucketType === "video" ? 15 * 1024 * 1024 : 2 * 1024 * 1024;
    if (fileBuffer.byteLength > maxBytes) {
      return new Response(JSON.stringify({
        success: false,
        error: bucketType === "video" ? "Video must be 1 minute or less and optimized." : "Image size too large."
      }), {
        status: 413,
        headers: { ...corsHeaders, "Content-Type": "application/json" }
      });
    }

    await targetBucket.put(objectKey, fileBuffer, {
      httpMetadata: {
        contentType: request.headers.get("Content-Type") || (bucketType === "video" ? "video/webm" : "image/webp"),
        cacheControl: "public, max-age=31536000, immutable"
      },
    });

    const domainMap = {
      image: "https://img.rorraxy.com",
      video: "https://vid.rorraxy.com"
    };

    const fileUrl = `${domainMap[bucketType] || "https://img.rorraxy.com"}/${objectKey}`;

    return new Response(JSON.stringify({
      success: true,
      message: "File uploaded to R2 successfully!",
      url: fileUrl,
      file_name: objectKey,
      size_kb: Math.round(fileBuffer.byteLength / 1024)
    }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" }
    });
  } catch (err) {
    return new Response(JSON.stringify({ success: false, error: err.message }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" }
    });
  }
}
