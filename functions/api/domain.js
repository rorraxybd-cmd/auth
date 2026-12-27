const RESERVED = new Set(['www', 'api', 'affiliate', 'auth', 'b2b', 'b2c', 'bd2', 'b']);

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }
  });

export function parseHost(hostHeader = '') {
  const host = hostHeader.split(':')[0].toLowerCase().trim();
  const parts = host.split('.');
  const isSubdomain = parts.length > 2 && parts.slice(-2).join('.') === 'rorraxy.com';
  const slug = isSubdomain ? parts[0] : null;
  const isDedicated = !slug || RESERVED.has(slug);
  return { host, slug, isDedicated };
}

export async function getDomainRecord(env, slug) {
  if (!slug || RESERVED.has(slug)) return null;
  return env.DB.prepare(
    `SELECT slug, category_type, title, logo_r2_key, template_key, meta_json, status, created_at, updated_at
     FROM domains WHERE slug = ? AND status = 'active'`
  ).bind(slug).first();
}

export async function onRequestGet({ request, env }) {
  const url = new URL(request.url);
  const { host, slug, isDedicated } = parseHost(url.searchParams.get('host') || request.headers.get('host'));

  if (isDedicated) return json({ ok: true, host, slug: null, mode: 'dedicated' });

  const domain = await getDomainRecord(env, slug);
  if (!domain) return json({ ok: false, error: 'domain_not_found', slug }, 404);

  const { results: pages } = await env.DB.prepare(
    `SELECT page_slug, title, content_json, status, created_at, updated_at
     FROM domain_pages WHERE domain_slug = ? AND status = 'published'`
  ).bind(slug).all();

  return json({ ok: true, host, mode: 'dynamic', domain, pages });
}

export async function onRequestPost({ request, env }) {
  const body = await request.json();
  const slug = String(body.slug || '').toLowerCase().trim();

  if (!slug || RESERVED.has(slug) || !/^[a-z0-9-]+$/.test(slug)) {
    return json({ ok: false, error: 'invalid_slug' }, 400);
  }

  const now = new Date().toISOString();

  await env.DB.prepare(
    `INSERT INTO domains (slug, category_type, title, logo_r2_key, template_key, meta_json, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(slug) DO UPDATE SET
       category_type = excluded.category_type,
       title = excluded.title,
       logo_r2_key = excluded.logo_r2_key,
       template_key = excluded.template_key,
       meta_json = excluded.meta_json,
       status = excluded.status,
       updated_at = excluded.updated_at`
  ).bind(
    slug,
    body.category_type || 'general',
    body.title || slug,
    body.logo_r2_key || '',
    body.template_key || 'default',
    JSON.stringify(body.meta || {}),
    body.status || 'active',
    now,
    now
  ).run();

  return json({ ok: true, slug, url: `https://${slug}.rorraxy.com`, updated_at: now });
}
