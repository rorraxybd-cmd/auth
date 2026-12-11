/**
 * Cloudflare Pages Function: /api/courses
 * D1 Database Binding Name: DB (env.DB)
 * Supports:
 * - GET: Fetch all 35 courses + episodes + feed creatives
 * - POST: Bulk upload multiple YouTube Share links for a course & unlock it
 * - PUT: Edit existing episode (title, episode_no, youtube_url, show_in_feed) & update course keywords/category
 * - DELETE: Remove an episode (and auto-revert course to coming_soon if 0 episodes remain)
 */

function extractYouTubeVideoId(rawUrl) {
  const str = String(rawUrl || '').trim();
  if (!str) return '';
  if (/^[a-zA-Z0-9_-]{11}$/.test(str)) return str;

  const patterns = [
    /(?:youtube\.com\/shorts\/)([a-zA-Z0-9_-]{11})/i,
    /(?:youtu\.be\/)([a-zA-Z0-9_-]{11})/i,
    /(?:youtube\.com\/watch\?v=)([a-zA-Z0-9_-]{11})/i,
    /(?:youtube\.com\/embed\/)([a-zA-Z0-9_-]{11})/i,
    /[?&]v=([a-zA-Z0-9_-]{11})/i
  ];
  for (const re of patterns) {
    const match = str.match(re);
    if (match && match[1]) return match[1];
  }
  return '';
}

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type'
    }
  });
}

export async function onRequestOptions() {
  return jsonResponse({ success: true }, 204);
}

export async function onRequestGet({ env }) {
  try {
    if (!env.DB) {
      return jsonResponse({ success: false, error: 'D1 binding (DB) not configured' }, 500);
    }

    const coursesRes = await env.DB.prepare(
      'SELECT * FROM craft_courses ORDER BY rowid ASC'
    ).all();

    const episodesRes = await env.DB.prepare(
      'SELECT * FROM craft_course_episodes ORDER BY course_id ASC, episode_no ASC, id ASC'
    ).all();

    const courses = coursesRes.results || [];
    const episodes = episodesRes.results || [];

    const episodesByCourse = {};
    for (const ep of episodes) {
      if (!episodesByCourse[ep.course_id]) episodesByCourse[ep.course_id] = [];
      episodesByCourse[ep.course_id].push(ep);
    }

    const enrichedCourses = courses.map(c => {
      const eps = episodesByCourse[c.id] || [];
      return {
        ...c,
        status: eps.length > 0 ? 'unlocked' : (c.status || 'coming_soon'),
        episodes: eps
      };
    });

    const feedCreatives = episodes.filter(ep => Number(ep.show_in_feed) === 1);

    return jsonResponse({
      success: true,
      courses: enrichedCourses,
      feed_creatives: feedCreatives
    });
  } catch (err) {
    return jsonResponse({ success: false, error: err.message || 'Failed to load courses' }, 500);
  }
}

/* একসাথে একাধিক পর্ব (Bulk Episodes) বা একটি পর্ব যুক্ত করা */
export async function onRequestPost({ request, env }) {
  try {
    if (!env.DB) {
      return jsonResponse({ success: false, error: 'D1 binding (DB) not configured' }, 500);
    }

    const body = await request.json();
    const courseId = String(body.course_id || '').trim();
    const mappedCategory = String(body.mapped_category || '').trim();
    const elementKeywords = body.element_keywords !== undefined ? String(body.element_keywords).trim() : null;

    if (!courseId) {
      return jsonResponse({ success: false, error: 'Course ID is required' }, 400);
    }

    const incomingItems = Array.isArray(body.episodes)
      ? body.episodes
      : [{
          episode_no: body.episode_no,
          title: body.title,
          youtube_url: body.youtube_url,
          show_in_feed: body.show_in_feed
        }];

    const now = Date.now();
    const inserted = [];

    for (let i = 0; i < incomingItems.length; i++) {
      const item = incomingItems[i];
      const youtubeUrl = String(item.youtube_url || '').trim();
      const youtubeId = extractYouTubeVideoId(youtubeUrl);
      if (!youtubeId) continue;

      const episodeNo = Math.max(1, parseInt(item.episode_no, 10) || (i + 1));
      const epTitle = String(item.title || `Episode ${episodeNo}`).trim();
      const showInFeed = item.show_in_feed === false || item.show_in_feed === 0 ? 0 : 1;

      await env.DB.prepare(
        `INSERT INTO craft_course_episodes (course_id, episode_no, title, youtube_url, youtube_id, show_in_feed, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(courseId, episodeNo, epTitle, youtubeUrl, youtubeId, showInFeed, now, now).run();

      inserted.push({ course_id: courseId, episode_no: episodeNo, title: epTitle, youtube_url: youtubeUrl, youtube_id: youtubeId, show_in_feed: showInFeed });
    }

    if (!inserted.length) {
      return jsonResponse({ success: false, error: 'No valid YouTube share links provided' }, 400);
    }

    // কোর্সটি স্বয়ংক্রিয়ভাবে আনলক করা এবং ক্যাটাগরি/উপাদান কীওয়ার্ড আপডেট করা
    if (mappedCategory && elementKeywords !== null) {
      await env.DB.prepare(
        `UPDATE craft_courses SET status = 'unlocked', mapped_category = ?, element_keywords = ?, updated_at = ? WHERE id = ?`
      ).bind(mappedCategory, elementKeywords, now, courseId).run();
    } else if (mappedCategory) {
      await env.DB.prepare(
        `UPDATE craft_courses SET status = 'unlocked', mapped_category = ?, updated_at = ? WHERE id = ?`
      ).bind(mappedCategory, now, courseId).run();
    } else {
      await env.DB.prepare(
        `UPDATE craft_courses SET status = 'unlocked', updated_at = ? WHERE id = ?`
      ).bind(now, courseId).run();
    }

    return jsonResponse({
      success: true,
      message: `${inserted.length} episode(s) published & course unlocked`,
      episodes: inserted
    });
  } catch (err) {
    return jsonResponse({ success: false, error: err.message || 'Failed to publish episodes' }, 500);
  }
}

/* অ্যাডমিন প্যানেল থেকে বিদ্যমান পর্ব বা কোর্স এডিট করা */
export async function onRequestPut({ request, env }) {
  try {
    if (!env.DB) {
      return jsonResponse({ success: false, error: 'D1 binding (DB) not configured' }, 500);
    }

    const body = await request.json();
    const now = Date.now();

    if (body.episode_id) {
      const epId = parseInt(body.episode_id, 10);
      const episodeNo = Math.max(1, parseInt(body.episode_no, 10) || 1);
      const title = String(body.title || `Episode ${episodeNo}`).trim();
      const youtubeUrl = String(body.youtube_url || '').trim();
      const youtubeId = extractYouTubeVideoId(youtubeUrl);
      const showInFeed = body.show_in_feed === false || body.show_in_feed === 0 ? 0 : 1;

      if (!youtubeId) {
        return jsonResponse({ success: false, error: 'Invalid YouTube share link' }, 400);
      }

      await env.DB.prepare(
        `UPDATE craft_course_episodes
         SET episode_no = ?, title = ?, youtube_url = ?, youtube_id = ?, show_in_feed = ?, updated_at = ?
         WHERE id = ?`
      ).bind(episodeNo, title, youtubeUrl, youtubeId, showInFeed, now, epId).run();
    }

    if (body.course_id) {
      const courseId = String(body.course_id).trim();
      const mappedCategory = String(body.mapped_category || '').trim();
      const elementKeywords = String(body.element_keywords || '').trim();
      if (mappedCategory) {
        await env.DB.prepare(
          `UPDATE craft_courses SET mapped_category = ?, element_keywords = ?, updated_at = ? WHERE id = ?`
        ).bind(mappedCategory, elementKeywords, now, courseId).run();
      }
    }

    return jsonResponse({ success: true, message: 'Course & episode updated successfully' });
  } catch (err) {
    return jsonResponse({ success: false, error: err.message || 'Failed to update course' }, 500);
  }
}

/* কোনো পর্ব ডিলিট করা (যদি সব পর্ব ডিলিট হয় তবে কোর্সটি আবার coming_soon হয়ে যাবে) */
export async function onRequestDelete({ request, env }) {
  try {
    if (!env.DB) {
      return jsonResponse({ success: false, error: 'D1 binding (DB) not configured' }, 500);
    }

    const url = new URL(request.url);
    const epId = parseInt(url.searchParams.get('episode_id') || '0', 10);
    const courseId = String(url.searchParams.get('course_id') || '').trim();

    if (!epId) {
      return jsonResponse({ success: false, error: 'episode_id is required' }, 400);
    }

    await env.DB.prepare('DELETE FROM craft_course_episodes WHERE id = ?').bind(epId).run();

    if (courseId) {
      const countRes = await env.DB.prepare(
        'SELECT COUNT(*) as total FROM craft_course_episodes WHERE course_id = ?'
      ).bind(courseId).first();

      if (!countRes || Number(countRes.total) === 0) {
        await env.DB.prepare(
          `UPDATE craft_courses SET status = 'coming_soon', updated_at = ? WHERE id = ?`
        ).bind(Date.now(), courseId).run();
      }
    }

    return jsonResponse({ success: true, message: 'Episode removed' });
  } catch (err) {
    return jsonResponse({ success: false, error: err.message || 'Failed to delete episode' }, 500);
  }
}
