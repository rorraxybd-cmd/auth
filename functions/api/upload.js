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
    const bucketType = (url.searchParams.get("type") || "image").toLowerCase();
    const folder = (url.searchParams.get("folder") || "")
      .replace(/[^a-zA-Z0-9_\/-]/g, "")
      .replace(/^\/+|\/+$/g, "");

    const targetBucket =
      bucketType === "video"
        ? (env.video || env.VIDEO || env.R2 || env.image)
        : (env.image || env.IMAGE || env.R2 || env.video);

    if (!targetBucket) {
      return new Response(JSON.stringify({
        success: false,
        error: `Cloudflare R2 Bucket binding for '${bucketType}' not found.`
      }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" }
      });
    }

    const rawName = request.headers.get("X-File-Name") || `file_${Date.now()}`;
    const baseWithoutExt = rawName.replace(/\.[^/.]+$/, "").replace(/[^a-zA-Z0-9_-]/g, "_");
    const finalExt = bucketType === "video" ? "webm" : "webp";
    const cleanBase = `${Date.now()}_${baseWithoutExt || "media"}.${finalExt}`;
    const objectKey = folder ? `${folder}/${cleanBase}` : cleanBase;

    const fileBuffer = await request.arrayBuffer();

    if (!fileBuffer || fileBuffer.byteLength === 0) {
      return new Response(JSON.stringify({ success: false, error: "Empty media buffer received." }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" }
      });
    }

    const maxBytes = bucketType === "video" ? 35 * 1024 * 1024 : 4 * 1024 * 1024;
    if (fileBuffer.byteLength > maxBytes) {
      return new Response(JSON.stringify({
        success: false,
        error: bucketType === "video"
          ? "Video exceeds 45 seconds or size limit."
          : "Image file size exceeds limit."
      }), {
        status: 413,
        headers: { ...corsHeaders, "Content-Type": "application/json" }
      });
    }

    const contentType =
      bucketType === "video"
        ? (request.headers.get("Content-Type") || "video/webm")
        : "image/webp";

    await targetBucket.put(objectKey, fileBuffer, {
      httpMetadata: {
        contentType,
        cacheControl: "public, max-age=31536000, immutable"
      }
    });

    // আপনার R2 'image' বাকেটের সঠিক Public Development URL বসিয়ে দেওয়া হলো
    const IMAGE_BASE_URL = env.R2_IMAGE_PUBLIC_URL || "https://pub-d00fd160ebda45dcb12f76909dcb5291.r2.dev";
    // আপনার R2 'video' বাকেটের সঠিক Public Development URL বসিয়ে দেওয়া হলো
    const VIDEO_BASE_URL = env.R2_VIDEO_PUBLIC_URL || "https://pub-5c37d304ec7c4fa5bdb86ed070e1d827.r2.dev";

    const fileUrl = `${bucketType === "video" ? VIDEO_BASE_URL : IMAGE_BASE_URL}/${objectKey}`;

    return new Response(JSON.stringify({
      success: true,
      message: `${bucketType === "video" ? "WebM video" : "WebP image"} uploaded to Cloudflare R2!`,
      url: fileUrl,
      file_name: objectKey,
      format: finalExt,
      size_kb: Math.round(fileBuffer.byteLength / 1024)
    }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" }
    });
  } catch (err) {
    return new Response(JSON.stringify({ success: false, error: err.message || "R2 Upload Error" }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" }
    });
  }
}
