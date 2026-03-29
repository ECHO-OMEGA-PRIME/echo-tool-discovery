/**
 * Echo Tool Discovery Worker v1.0.0
 *
 * Unified tool index for the ECHO ecosystem. Catalogs every capability
 * (engines, bots, scrapers, knowledge, voice, search, AI models),
 * tracks usage, computes rankings, and recommends tool chains.
 *
 * Deploy: npx wrangler deploy
 */

import { Hono } from 'hono';
import { cors } from 'hono/cors';

const ALLOWED_ORIGINS = ['https://echo-ept.com','https://www.echo-ept.com','https://echo-op.com','https://profinishusa.com','https://bgat.echo-op.com'];

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface Env {
  DB: D1Database;
  CACHE: KVNamespace;
  SDK_GATEWAY: Fetcher;
  ENGINE_RUNTIME: Fetcher;
  KNOWLEDGE_FORGE: Fetcher;
  WORKER_VERSION: string;
}

interface Envelope<T = unknown> {
  success: boolean;
  data: T | null;
  error: { message: string; code: string } | null;
  meta: { ts: string; version: string; service: string; latency_ms?: number };
}

interface AuthInfo {
  tenant_id: string;
  plan: string;
  scopes: string[];
  type: string;
}

interface Tool {
  id: string;
  name: string;
  category: string;
  subcategory: string | null;
  description: string;
  provider: string;
  endpoint: string | null;
  method: string;
  auth_required: number;
  input_schema: string;
  output_schema: string;
  tags: string;
  tier: string;
  rate_limit: number;
  avg_latency_ms: number;
  success_rate: number;
  popularity_score: number;
  examples: string;
  status: string;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function ok<T>(data: T, version: string, latency_ms?: number): Envelope<T> {
  return {
    success: true,
    data,
    error: null,
    meta: { ts: new Date().toISOString(), version, service: 'echo-tool-discovery', latency_ms },
  };
}

function err(message: string, code: string, version: string): Envelope<null> {
  return {
    success: false,
    data: null,
    error: { message, code },
    meta: { ts: new Date().toISOString(), version, service: 'echo-tool-discovery' },
  };
}

function log(level: string, message: string, extra?: Record<string, unknown>): void {
  console.log(JSON.stringify({ ts: new Date().toISOString(), level, service: 'echo-tool-discovery', message, ...extra }));
}

async function authenticate(c: { req: { header: (n: string) => string | undefined }; env: Env }): Promise<AuthInfo | null> {
  const apiKey = c.req.header('X-Echo-API-Key') || c.req.header('Authorization')?.replace(/^Bearer\s+/i, '');
  if (!apiKey) return null;
  try {
    const resp = await c.env.SDK_GATEWAY.fetch('https://gateway/auth/whoami', {
      headers: { 'X-Echo-API-Key': apiKey },
    });
    if (!resp.ok) return null;
    const body = (await resp.json()) as Envelope<AuthInfo>;
    return body.data;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// App
// ---------------------------------------------------------------------------

const app = new Hono<{ Bindings: Env }>();

app.use('*', cors({ origin: (o) => ALLOWED_ORIGINS.includes(o) ? o : ALLOWED_ORIGINS[0], allowHeaders: ['Content-Type', 'X-Echo-API-Key', 'Authorization'], allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'], maxAge: 86400 }));

// Security headers middleware
app.use('*', async (c, next) => {
  await next();
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('X-Frame-Options', 'DENY');
  c.header('X-XSS-Protection', '1; mode=block');
  c.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  c.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
});

// ── Health ──────────────────────────────────────────────────────────────────

app.get("/", (c) => c.json({ service: 'echo-tool-discovery', status: 'operational' }));

app.get('/health', async (c) => {
  const v = c.env.WORKER_VERSION || '1.0.0';
  let dbOk = false;
  let toolCount = 0;
  try {
    const r = await c.env.DB.prepare('SELECT COUNT(*) as c FROM tools').first<{ c: number }>();
    dbOk = true;
    toolCount = r?.c || 0;
  } catch { /* D1 error */ }

  return c.json(ok({
    status: dbOk ? 'healthy' : 'degraded',
    version: v,
    tools_indexed: toolCount,
    bindings: { d1: dbOk, kv: true, sdk_gateway: true },
  }, v));
});

// ── Categories ──────────────────────────────────────────────────────────────

app.get('/categories', async (c) => {
  const v = c.env.WORKER_VERSION;
  const start = Date.now();

  const cached = await c.env.CACHE.get('categories', 'json');
  if (cached) return c.json(ok(cached, v, Date.now() - start));

  const rows = await c.env.DB.prepare('SELECT * FROM categories ORDER BY name').all();
  const data = rows.results || [];
  await c.env.CACHE.put('categories', JSON.stringify(data), { expirationTtl: 3600 });
  return c.json(ok(data, v, Date.now() - start));
});

// ── Tools: List ─────────────────────────────────────────────────────────────

app.get('/tools', async (c) => {
  const v = c.env.WORKER_VERSION;
  const start = Date.now();
  const { category, tier, provider, tag, q, sort, order, limit: lim, offset: off } = c.req.query();

  const conditions: string[] = ["status = 'active'"];
  const binds: unknown[] = [];

  if (category) { conditions.push('category = ?'); binds.push(category); }
  if (tier) { conditions.push('tier = ?'); binds.push(tier); }
  if (provider) { conditions.push('provider = ?'); binds.push(provider); }
  if (tag) { conditions.push("tags LIKE ?"); binds.push(`%"${tag}"%`); }
  if (q) { conditions.push('(name LIKE ? OR description LIKE ?)'); binds.push(`%${q}%`, `%${q}%`); }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const sortCol = sort === 'popularity' ? 'popularity_score' : sort === 'latency' ? 'avg_latency_ms' : sort === 'name' ? 'name' : 'popularity_score';
  const sortDir = order === 'asc' ? 'ASC' : 'DESC';
  const limit = Math.min(parseInt(lim || '50', 10), 200);
  const offset = parseInt(off || '0', 10);

  const countQ = await c.env.DB.prepare(`SELECT COUNT(*) as c FROM tools ${where}`).bind(...binds).first<{ c: number }>();
  const total = countQ?.c || 0;

  const rows = await c.env.DB.prepare(
    `SELECT * FROM tools ${where} ORDER BY ${sortCol} ${sortDir} LIMIT ? OFFSET ?`
  ).bind(...binds, limit, offset).all<Tool>();

  const tools = (rows.results || []).map((t) => ({
    ...t,
    tags: safeJson(t.tags, []),
    examples: safeJson(t.examples, []),
    input_schema: safeJson(t.input_schema, {}),
    output_schema: safeJson(t.output_schema, {}),
  }));

  return c.json(ok({ tools, total, limit, offset }, v, Date.now() - start));
});

// ── Tools: Get ──────────────────────────────────────────────────────────────

app.get('/tools/:id', async (c) => {
  const v = c.env.WORKER_VERSION;
  const start = Date.now();
  const id = c.req.param('id');

  const tool = await c.env.DB.prepare('SELECT * FROM tools WHERE id = ?').bind(id).first<Tool>();
  if (!tool) return c.json(err('Tool not found', 'TOOL_NOT_FOUND', v), 404);

  // Fetch usage stats
  const stats = await c.env.DB.prepare(
    `SELECT COUNT(*) as total_calls, AVG(latency_ms) as avg_latency,
            SUM(CASE WHEN success=1 THEN 1 ELSE 0 END) as successes
     FROM tool_usage WHERE tool_id = ? AND created_at > datetime('now', '-30 days')`
  ).bind(id).first<{ total_calls: number; avg_latency: number; successes: number }>();

  // Fetch reviews summary
  const reviews = await c.env.DB.prepare(
    `SELECT COUNT(*) as count, AVG(rating) as avg_rating FROM tool_reviews WHERE tool_id = ?`
  ).bind(id).first<{ count: number; avg_rating: number }>();

  // Related chains
  const chains = await c.env.DB.prepare(
    `SELECT * FROM tool_chains WHERE tools LIKE ?`
  ).bind(`%${id}%`).all();

  return c.json(ok({
    ...tool,
    tags: safeJson(tool.tags, []),
    examples: safeJson(tool.examples, []),
    input_schema: safeJson(tool.input_schema, {}),
    output_schema: safeJson(tool.output_schema, {}),
    stats_30d: {
      total_calls: stats?.total_calls || 0,
      avg_latency_ms: Math.round((stats?.avg_latency || 0) * 100) / 100,
      success_rate: stats?.total_calls ? (stats.successes || 0) / stats.total_calls : 1,
    },
    reviews: {
      count: reviews?.count || 0,
      avg_rating: Math.round((reviews?.avg_rating || 0) * 10) / 10,
    },
    chains: (chains.results || []).map((ch: Record<string, unknown>) => ({
      ...ch,
      tools: safeJson(ch.tools as string, []),
    })),
  }, v, Date.now() - start));
});

// ── Tools: Register (admin) ─────────────────────────────────────────────────

app.post('/tools', async (c) => {
  const v = c.env.WORKER_VERSION;
  const auth = await authenticate(c);
  if (!auth) return c.json(err('Unauthorized', 'UNAUTHORIZED', v), 401);
  if (auth.plan !== 'internal') return c.json(err('Admin only', 'FORBIDDEN', v), 403);

  const body = await c.req.json<Partial<Tool>>();
  if (!body.id || !body.name || !body.category || !body.description || !body.provider) {
    return c.json(err('Missing required fields: id, name, category, description, provider', 'VALIDATION_ERROR', v), 400);
  }

  await c.env.DB.prepare(
    `INSERT OR REPLACE INTO tools (id, name, category, subcategory, description, provider, endpoint, method, auth_required, input_schema, output_schema, tags, tier, rate_limit, examples, status, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', datetime('now'))`
  ).bind(
    body.id, body.name, body.category, body.subcategory || null, body.description, body.provider,
    body.endpoint || null, body.method || 'POST', body.auth_required ?? 1,
    typeof body.input_schema === 'string' ? body.input_schema : JSON.stringify(body.input_schema || {}),
    typeof body.output_schema === 'string' ? body.output_schema : JSON.stringify(body.output_schema || {}),
    typeof body.tags === 'string' ? body.tags : JSON.stringify(body.tags || []),
    body.tier || 'free', body.rate_limit || 60,
    typeof body.examples === 'string' ? body.examples : JSON.stringify(body.examples || []),
  ).run();

  // Update category count
  await c.env.DB.prepare(
    `UPDATE categories SET tool_count = (SELECT COUNT(*) FROM tools WHERE category = ? AND status = 'active') WHERE id = ?`
  ).bind(body.category, body.category).run();

  log('info', 'Tool registered', { tool_id: body.id, category: body.category });
  return c.json(ok({ id: body.id, status: 'registered' }, v), 201);
});

// ── Tools: Bulk Register (admin) ────────────────────────────────────────────

app.post('/tools/bulk', async (c) => {
  const v = c.env.WORKER_VERSION;
  const auth = await authenticate(c);
  if (!auth) return c.json(err('Unauthorized', 'UNAUTHORIZED', v), 401);
  if (auth.plan !== 'internal') return c.json(err('Admin only', 'FORBIDDEN', v), 403);

  const body = await c.req.json<{ tools: Partial<Tool>[] }>();
  if (!body.tools || !Array.isArray(body.tools)) {
    return c.json(err('Expected { tools: [...] }', 'VALIDATION_ERROR', v), 400);
  }

  let registered = 0;
  let skipped = 0;
  const stmts = body.tools
    .filter((t) => t.id && t.name && t.category && t.description && t.provider)
    .map((t) => {
      registered++;
      return c.env.DB.prepare(
        `INSERT OR REPLACE INTO tools (id, name, category, subcategory, description, provider, endpoint, method, auth_required, input_schema, output_schema, tags, tier, rate_limit, examples, status, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', datetime('now'))`
      ).bind(
        t.id, t.name, t.category, t.subcategory || null, t.description, t.provider,
        t.endpoint || null, t.method || 'POST', t.auth_required ?? 1,
        typeof t.input_schema === 'string' ? t.input_schema : JSON.stringify(t.input_schema || {}),
        typeof t.output_schema === 'string' ? t.output_schema : JSON.stringify(t.output_schema || {}),
        typeof t.tags === 'string' ? t.tags : JSON.stringify(t.tags || []),
        t.tier || 'free', t.rate_limit || 60,
        typeof t.examples === 'string' ? t.examples : JSON.stringify(t.examples || []),
      );
    });

  skipped = body.tools.length - registered;

  if (stmts.length > 0) {
    // D1 batch limit is 100 statements
    for (let i = 0; i < stmts.length; i += 100) {
      await c.env.DB.batch(stmts.slice(i, i + 100));
    }
  }

  log('info', 'Bulk tool registration', { registered, skipped });
  return c.json(ok({ registered, skipped, total: body.tools.length }, v), 201);
});

// ── Tool Chains ─────────────────────────────────────────────────────────────

app.get('/chains', async (c) => {
  const v = c.env.WORKER_VERSION;
  const start = Date.now();
  const { category, q } = c.req.query();

  let sql = 'SELECT * FROM tool_chains';
  const binds: unknown[] = [];
  const conditions: string[] = [];

  if (category) { conditions.push('category = ?'); binds.push(category); }
  if (q) { conditions.push('(name LIKE ? OR description LIKE ? OR use_case LIKE ?)'); binds.push(`%${q}%`, `%${q}%`, `%${q}%`); }

  if (conditions.length) sql += ` WHERE ${conditions.join(' AND ')}`;
  sql += ' ORDER BY popularity DESC';

  const rows = await c.env.DB.prepare(sql).bind(...binds).all();
  const chains = (rows.results || []).map((ch: Record<string, unknown>) => ({
    ...ch,
    tools: safeJson(ch.tools as string, []),
  }));

  return c.json(ok(chains, v, Date.now() - start));
});

app.get('/chains/:id', async (c) => {
  const v = c.env.WORKER_VERSION;
  const id = c.req.param('id');
  const chain = await c.env.DB.prepare('SELECT * FROM tool_chains WHERE id = ?').bind(id).first();
  if (!chain) return c.json(err('Chain not found', 'CHAIN_NOT_FOUND', v), 404);

  const toolIds = safeJson((chain as Record<string, unknown>).tools as string, []) as string[];
  const tools: unknown[] = [];
  for (const tid of toolIds) {
    const cleanId = tid.split(':')[0];
    const t = await c.env.DB.prepare('SELECT id, name, description, category, tier FROM tools WHERE id = ?').bind(cleanId).first();
    if (t) tools.push(t);
  }

  return c.json(ok({ ...chain, tools: toolIds, tool_details: tools }, v));
});

app.post('/chains', async (c) => {
  const v = c.env.WORKER_VERSION;
  const auth = await authenticate(c);
  if (!auth) return c.json(err('Unauthorized', 'UNAUTHORIZED', v), 401);
  if (auth.plan !== 'internal') return c.json(err('Admin only', 'FORBIDDEN', v), 403);

  const body = await c.req.json<{ id: string; name: string; description: string; tools: string[]; category: string; use_case: string }>();
  if (!body.id || !body.name || !body.tools?.length) {
    return c.json(err('Missing required fields', 'VALIDATION_ERROR', v), 400);
  }

  await c.env.DB.prepare(
    'INSERT OR REPLACE INTO tool_chains (id, name, description, tools, category, use_case) VALUES (?, ?, ?, ?, ?, ?)'
  ).bind(body.id, body.name, body.description, JSON.stringify(body.tools), body.category, body.use_case).run();

  return c.json(ok({ id: body.id, status: 'created' }, v), 201);
});

// ── Search ──────────────────────────────────────────────────────────────────

app.get('/search', async (c) => {
  const v = c.env.WORKER_VERSION;
  const start = Date.now();
  const q = c.req.query('q');
  if (!q) return c.json(err('Missing query parameter: q', 'VALIDATION_ERROR', v), 400);

  const limit = Math.min(parseInt(c.req.query('limit') || '20', 10), 100);

  // Search tools
  const toolResults = await c.env.DB.prepare(
    `SELECT id, name, category, description, tier, popularity_score, avg_latency_ms
     FROM tools WHERE status = 'active' AND (name LIKE ? OR description LIKE ? OR tags LIKE ?)
     ORDER BY popularity_score DESC LIMIT ?`
  ).bind(`%${q}%`, `%${q}%`, `%${q}%`, limit).all();

  // Search chains
  const chainResults = await c.env.DB.prepare(
    `SELECT id, name, description, category, use_case
     FROM tool_chains WHERE name LIKE ? OR description LIKE ? OR use_case LIKE ?
     ORDER BY popularity DESC LIMIT ?`
  ).bind(`%${q}%`, `%${q}%`, `%${q}%`, Math.min(limit, 10)).all();

  // Search categories
  const catResults = await c.env.DB.prepare(
    `SELECT id, name, description, tool_count
     FROM categories WHERE name LIKE ? OR description LIKE ?
     LIMIT ?`
  ).bind(`%${q}%`, `%${q}%`, 10).all();

  return c.json(ok({
    query: q,
    tools: toolResults.results || [],
    chains: (chainResults.results || []).map((ch: Record<string, unknown>) => ({ ...ch, tools: safeJson(ch.tools as string, []) })),
    categories: catResults.results || [],
    total_results: (toolResults.results?.length || 0) + (chainResults.results?.length || 0) + (catResults.results?.length || 0),
  }, v, Date.now() - start));
});

// ── Recommendations ─────────────────────────────────────────────────────────

app.get('/recommend', async (c) => {
  const v = c.env.WORKER_VERSION;
  const start = Date.now();
  const task = c.req.query('task');
  if (!task) return c.json(err('Missing query parameter: task', 'VALIDATION_ERROR', v), 400);

  // Keyword extraction for matching
  const keywords = task.toLowerCase().split(/\s+/).filter((w) => w.length > 3);
  const likeConditions = keywords.map(() => '(name LIKE ? OR description LIKE ? OR tags LIKE ?)').join(' OR ');
  const likeBinds = keywords.flatMap((k) => [`%${k}%`, `%${k}%`, `%${k}%`]);

  // Find matching tools
  let tools: Record<string, unknown>[] = [];
  if (likeConditions) {
    const toolRows = await c.env.DB.prepare(
      `SELECT id, name, category, description, tier, popularity_score, avg_latency_ms
       FROM tools WHERE status = 'active' AND (${likeConditions})
       ORDER BY popularity_score DESC LIMIT 10`
    ).bind(...likeBinds).all();
    tools = toolRows.results || [];
  }

  // Find matching chains
  let chains: Record<string, unknown>[] = [];
  if (likeConditions) {
    const chainLikeConditions = keywords.map(() => '(name LIKE ? OR description LIKE ? OR use_case LIKE ?)').join(' OR ');
    const chainLikeBinds = keywords.flatMap((k) => [`%${k}%`, `%${k}%`, `%${k}%`]);
    const chainRows = await c.env.DB.prepare(
      `SELECT * FROM tool_chains WHERE ${chainLikeConditions} ORDER BY popularity DESC LIMIT 5`
    ).bind(...chainLikeBinds).all();
    chains = (chainRows.results || []).map((ch: Record<string, unknown>) => ({ ...ch, tools: safeJson(ch.tools as string, []) }));
  }

  return c.json(ok({
    task,
    recommended_tools: tools,
    recommended_chains: chains,
    suggestion: chains.length > 0
      ? `For "${task}", we recommend the "${(chains[0] as Record<string, unknown>).name}" pipeline which combines ${(safeJson((chains[0] as Record<string, unknown>).tools as string, []) as string[]).length} tools.`
      : tools.length > 0
        ? `Found ${tools.length} tools matching "${task}". Top pick: ${(tools[0] as Record<string, unknown>).name}.`
        : `No specific tools found for "${task}". Try searching with different keywords or browse /categories.`,
  }, v, Date.now() - start));
});

// ── Usage Tracking ──────────────────────────────────────────────────────────

app.post('/usage', async (c) => {
  const v = c.env.WORKER_VERSION;
  const auth = await authenticate(c);
  if (!auth) return c.json(err('Unauthorized', 'UNAUTHORIZED', v), 401);

  const body = await c.req.json<{ tool_id: string; latency_ms?: number; success?: boolean }>();
  if (!body.tool_id) return c.json(err('Missing tool_id', 'VALIDATION_ERROR', v), 400);

  await c.env.DB.prepare(
    'INSERT INTO tool_usage (tool_id, tenant_id, latency_ms, success) VALUES (?, ?, ?, ?)'
  ).bind(body.tool_id, auth.tenant_id, body.latency_ms || 0, body.success !== false ? 1 : 0).run();

  return c.json(ok({ recorded: true }, v));
});

// ── Reviews ─────────────────────────────────────────────────────────────────

app.get('/tools/:id/reviews', async (c) => {
  const v = c.env.WORKER_VERSION;
  const id = c.req.param('id');
  const rows = await c.env.DB.prepare(
    'SELECT * FROM tool_reviews WHERE tool_id = ? ORDER BY created_at DESC LIMIT 50'
  ).bind(id).all();
  return c.json(ok(rows.results || [], v));
});

app.post('/tools/:id/reviews', async (c) => {
  const v = c.env.WORKER_VERSION;
  const auth = await authenticate(c);
  if (!auth) return c.json(err('Unauthorized', 'UNAUTHORIZED', v), 401);

  const id = c.req.param('id');
  const body = await c.req.json<{ rating: number; comment?: string }>();
  if (!body.rating || body.rating < 1 || body.rating > 5) {
    return c.json(err('Rating must be 1-5', 'VALIDATION_ERROR', v), 400);
  }

  await c.env.DB.prepare(
    'INSERT OR REPLACE INTO tool_reviews (tool_id, tenant_id, rating, comment) VALUES (?, ?, ?, ?)'
  ).bind(id, auth.tenant_id, body.rating, body.comment || null).run();

  return c.json(ok({ recorded: true }, v));
});

// ── Stats ───────────────────────────────────────────────────────────────────

app.get('/stats', async (c) => {
  const v = c.env.WORKER_VERSION;
  const start = Date.now();

  const cached = await c.env.CACHE.get('stats', 'json');
  if (cached) return c.json(ok(cached, v, Date.now() - start));

  const toolCount = await c.env.DB.prepare("SELECT COUNT(*) as c FROM tools WHERE status='active'").first<{ c: number }>();
  const chainCount = await c.env.DB.prepare('SELECT COUNT(*) as c FROM tool_chains').first<{ c: number }>();
  const catCount = await c.env.DB.prepare('SELECT COUNT(*) as c FROM categories').first<{ c: number }>();
  const usageCount = await c.env.DB.prepare('SELECT COUNT(*) as c FROM tool_usage').first<{ c: number }>();
  const reviewCount = await c.env.DB.prepare('SELECT COUNT(*) as c FROM tool_reviews').first<{ c: number }>();

  const topTools = await c.env.DB.prepare(
    `SELECT id, name, category, popularity_score FROM tools WHERE status='active' ORDER BY popularity_score DESC LIMIT 10`
  ).all();

  const categoryBreakdown = await c.env.DB.prepare(
    `SELECT category, COUNT(*) as count FROM tools WHERE status='active' GROUP BY category ORDER BY count DESC`
  ).all();

  const data = {
    total_tools: toolCount?.c || 0,
    total_chains: chainCount?.c || 0,
    total_categories: catCount?.c || 0,
    total_usage_events: usageCount?.c || 0,
    total_reviews: reviewCount?.c || 0,
    top_tools: topTools.results || [],
    by_category: categoryBreakdown.results || [],
  };

  await c.env.CACHE.put('stats', JSON.stringify(data), { expirationTtl: 300 });
  return c.json(ok(data, v, Date.now() - start));
});

// ── Sync: Import tools from Engine Runtime ──────────────────────────────────

app.post('/sync/engines', async (c) => {
  const v = c.env.WORKER_VERSION;
  const auth = await authenticate(c);
  if (!auth) return c.json(err('Unauthorized', 'UNAUTHORIZED', v), 401);
  if (auth.plan !== 'internal') return c.json(err('Admin only', 'FORBIDDEN', v), 403);

  const start = Date.now();
  log('info', 'Starting engine sync');

  try {
    // Get engine stats from Engine Runtime
    const statsResp = await c.env.ENGINE_RUNTIME.fetch('https://engine/stats');
    if (!statsResp.ok) return c.json(err('Engine Runtime unavailable', 'SYNC_ERROR', v), 502);
    const statsData = (await statsResp.json()) as { ok: boolean; categories: Array<{ category: string; c: number; doctrines: number }> };

    if (!statsData.ok || !statsData.categories) {
      return c.json(err('Invalid Engine Runtime response', 'SYNC_ERROR', v), 502);
    }

    const stmts: D1PreparedStatement[] = [];
    let registered = 0;

    for (const cat of statsData.categories) {
      const toolId = `engine.${cat.category.toLowerCase().replace(/[^a-z0-9]/g, '-')}`;
      stmts.push(
        c.env.DB.prepare(
          `INSERT OR REPLACE INTO tools (id, name, category, subcategory, description, provider, endpoint, method, auth_required, tags, tier, status, updated_at)
           VALUES (?, ?, 'engines', ?, ?, 'echo-engine-runtime', ?, 'GET', 1, ?, 'free', 'active', datetime('now'))`
        ).bind(
          toolId,
          `${cat.category} Engine`,
          `engines.${cat.category.toLowerCase().replace(/[^a-z0-9]/g, '-')}`,
          `${cat.c} engines with ${cat.doctrines} doctrines in the ${cat.category} domain`,
          `/engine/domain/${encodeURIComponent(cat.category)}/query`,
          JSON.stringify([cat.category.toLowerCase(), 'engine', 'doctrine']),
        )
      );
      registered++;
    }

    // Batch in groups of 100
    for (let i = 0; i < stmts.length; i += 100) {
      await c.env.DB.batch(stmts.slice(i, i + 100));
    }

    // Update category counts
    await c.env.DB.prepare(
      `UPDATE categories SET tool_count = (SELECT COUNT(*) FROM tools WHERE category = 'engines' AND status = 'active') WHERE id = 'engines'`
    ).run();

    log('info', 'Engine sync complete', { registered, duration_ms: Date.now() - start });
    return c.json(ok({ synced: registered, source: 'engine-runtime', duration_ms: Date.now() - start }, v));
  } catch (e) {
    log('error', 'Engine sync failed', { error: String(e) });
    return c.json(err('Sync failed: ' + String(e), 'SYNC_ERROR', v), 500);
  }
});

// ── Sync: Import knowledge categories ───────────────────────────────────────

app.post('/sync/knowledge', async (c) => {
  const v = c.env.WORKER_VERSION;
  const auth = await authenticate(c);
  if (!auth) return c.json(err('Unauthorized', 'UNAUTHORIZED', v), 401);
  if (auth.plan !== 'internal') return c.json(err('Admin only', 'FORBIDDEN', v), 403);

  const start = Date.now();
  try {
    const resp = await c.env.KNOWLEDGE_FORGE.fetch('https://forge/categories');
    if (!resp.ok) return c.json(err('Knowledge Forge unavailable', 'SYNC_ERROR', v), 502);
    const data = (await resp.json()) as { success: boolean; data: { categories: Array<{ category: string; count: number }> } };

    if (!data.success) return c.json(err('Invalid Knowledge Forge response', 'SYNC_ERROR', v), 502);

    const stmts: D1PreparedStatement[] = [];
    let registered = 0;

    for (const cat of data.data?.categories || []) {
      const toolId = `knowledge.${cat.category.toLowerCase().replace(/[^a-z0-9]/g, '-')}`;
      stmts.push(
        c.env.DB.prepare(
          `INSERT OR REPLACE INTO tools (id, name, category, description, provider, endpoint, method, auth_required, tags, tier, status, updated_at)
           VALUES (?, ?, 'knowledge', ?, 'echo-knowledge-forge', '/knowledge/search', 'POST', 1, ?, 'free', 'active', datetime('now'))`
        ).bind(
          toolId,
          `Knowledge: ${cat.category}`,
          `${cat.count} documents in the ${cat.category} category`,
          JSON.stringify([cat.category.toLowerCase(), 'knowledge', 'documents']),
        )
      );
      registered++;
    }

    for (let i = 0; i < stmts.length; i += 100) {
      await c.env.DB.batch(stmts.slice(i, i + 100));
    }

    log('info', 'Knowledge sync complete', { registered, duration_ms: Date.now() - start });
    return c.json(ok({ synced: registered, source: 'knowledge-forge', duration_ms: Date.now() - start }, v));
  } catch (e) {
    log('error', 'Knowledge sync failed', { error: String(e) });
    return c.json(err('Sync failed: ' + String(e), 'SYNC_ERROR', v), 500);
  }
});

// ── Popularity Recalculation (cron) ─────────────────────────────────────────

async function recalcPopularity(db: D1Database): Promise<number> {
  // Score = weighted sum of: usage count (0.5), success rate (0.2), review avg (0.2), recency (0.1)
  const tools = await db.prepare("SELECT id FROM tools WHERE status='active'").all<{ id: string }>();
  let updated = 0;

  for (const tool of tools.results || []) {
    const usage = await db.prepare(
      `SELECT COUNT(*) as cnt, AVG(CASE WHEN success=1 THEN 1.0 ELSE 0.0 END) as sr
       FROM tool_usage WHERE tool_id = ? AND created_at > datetime('now', '-30 days')`
    ).bind(tool.id).first<{ cnt: number; sr: number }>();

    const review = await db.prepare(
      'SELECT AVG(rating) as avg FROM tool_reviews WHERE tool_id = ?'
    ).bind(tool.id).first<{ avg: number }>();

    const cnt = usage?.cnt || 0;
    const sr = usage?.sr || 1.0;
    const avgRating = review?.avg || 3.0;

    // Normalize: usage 0-1000 -> 0-1, success 0-1, rating 1-5 -> 0-1
    const usageScore = Math.min(cnt / 1000, 1);
    const successScore = sr;
    const ratingScore = (avgRating - 1) / 4;
    const popularity = (usageScore * 0.5 + successScore * 0.2 + ratingScore * 0.2 + 0.1) * 100;

    await db.prepare(
      'UPDATE tools SET popularity_score = ?, avg_latency_ms = COALESCE((SELECT AVG(latency_ms) FROM tool_usage WHERE tool_id = ? AND created_at > datetime("now", "-7 days")), 0), success_rate = ?, updated_at = datetime("now") WHERE id = ?'
    ).bind(Math.round(popularity * 100) / 100, tool.id, sr, tool.id).run();
    updated++;
  }

  return updated;
}

// ── Cron Handler ────────────────────────────────────────────────────────────

async function handleScheduled(event: ScheduledEvent, env: Env): Promise<void> {
  const dt = new Date(event.scheduledTime);
  const hour = dt.getUTCHours();
  const day = dt.getUTCDay();

  if (hour % 12 === 0) {
    // Every 12 hours: recalculate popularity scores
    log('info', 'Cron: recalculating popularity');
    const updated = await recalcPopularity(env.DB);
    log('info', 'Cron: popularity updated', { tools_updated: updated });

    // Clear stats cache
    await env.CACHE.delete('stats');
    await env.CACHE.delete('categories');
  }

  if (day === 1 && hour === 0) {
    // Monday midnight: cleanup old usage data (>90 days)
    log('info', 'Cron: cleaning old usage data');
    await env.DB.prepare("DELETE FROM tool_usage WHERE created_at < datetime('now', '-90 days')").run();
  }
}

// ── Function Catalog: Search 1.37M functions ──────────────────────────────

app.get('/functions/search', async (c) => {
  const v = c.env.WORKER_VERSION;
  const start = Date.now();
  const q = c.req.query('q');
  if (!q) return c.json(err('Missing query parameter: q', 'VALIDATION_ERROR', v), 400);

  const limit = Math.min(parseInt(c.req.query('limit') || '20', 10), 100);
  const offset = parseInt(c.req.query('offset') || '0', 10);

  // Use LIKE search for reliability (FTS5 can fail on some query patterns)
  const searchTerm = `%${q}%`;
  const results = await c.env.DB.prepare(
    `SELECT id, name, file_path, args, is_async, line_number,
            decorators, has_docstring, source_drive, directory
     FROM function_catalog
     WHERE name LIKE ? OR file_path LIKE ?
     ORDER BY CASE WHEN name LIKE ? THEN 0 ELSE 1 END, name
     LIMIT ? OFFSET ?`
  ).bind(searchTerm, searchTerm, searchTerm, limit, offset).all();

  const countQ = await c.env.DB.prepare(
    'SELECT COUNT(*) as c FROM function_catalog WHERE name LIKE ? OR file_path LIKE ?'
  ).bind(searchTerm, searchTerm).first<{ c: number }>();

  return c.json(ok({
    query: q,
    functions: (results.results || []).map((f: Record<string, unknown>) => ({
      ...f,
      args: safeJson(f.args as string, []),
      decorators: safeJson(f.decorators as string, []),
      is_async: f.is_async === 1,
      has_docstring: f.has_docstring === 1,
    })),
    total: countQ?.c || 0,
    limit,
    offset,
  }, v, Date.now() - start));
});

app.get('/functions/stats', async (c) => {
  const v = c.env.WORKER_VERSION;
  const start = Date.now();

  const total = await c.env.DB.prepare('SELECT COUNT(*) as c FROM function_catalog').first<{ c: number }>();
  const bySource = await c.env.DB.prepare(
    'SELECT source_drive, COUNT(*) as count FROM function_catalog GROUP BY source_drive'
  ).all();
  const topDirs = await c.env.DB.prepare(
    'SELECT directory, COUNT(*) as count FROM function_catalog GROUP BY directory ORDER BY count DESC LIMIT 20'
  ).all();
  const asyncCount = await c.env.DB.prepare('SELECT COUNT(*) as c FROM function_catalog WHERE is_async = 1').first<{ c: number }>();
  const docstringCount = await c.env.DB.prepare('SELECT COUNT(*) as c FROM function_catalog WHERE has_docstring = 1').first<{ c: number }>();

  // Check ingestion progress
  const progress = await c.env.DB.prepare("SELECT key, value FROM catalog_stats").all();

  return c.json(ok({
    total_functions: total?.c || 0,
    by_source: bySource.results || [],
    top_directories: topDirs.results || [],
    async_functions: asyncCount?.c || 0,
    documented_functions: docstringCount?.c || 0,
    ingestion: Object.fromEntries((progress.results || []).map((r: Record<string, unknown>) => [r.key, r.value])),
  }, v, Date.now() - start));
});

app.get('/functions/by-file', async (c) => {
  const v = c.env.WORKER_VERSION;
  const start = Date.now();
  const path = c.req.query('path');
  if (!path) return c.json(err('Missing query parameter: path', 'VALIDATION_ERROR', v), 400);

  const results = await c.env.DB.prepare(
    `SELECT id, name, args, is_async, line_number, decorators, has_docstring
     FROM function_catalog WHERE file_path LIKE ? ORDER BY line_number`
  ).bind(`%${path}%`).all();

  return c.json(ok({
    path,
    functions: (results.results || []).map((f: Record<string, unknown>) => ({
      ...f,
      args: safeJson(f.args as string, []),
      decorators: safeJson(f.decorators as string, []),
      is_async: f.is_async === 1,
      has_docstring: f.has_docstring === 1,
    })),
    count: results.results?.length || 0,
  }, v, Date.now() - start));
});

app.get('/functions/by-directory', async (c) => {
  const v = c.env.WORKER_VERSION;
  const start = Date.now();
  const dir = c.req.query('dir');
  if (!dir) return c.json(err('Missing query parameter: dir', 'VALIDATION_ERROR', v), 400);

  const limit = Math.min(parseInt(c.req.query('limit') || '50', 10), 200);
  const results = await c.env.DB.prepare(
    'SELECT id, name, file_path, is_async, line_number, has_docstring FROM function_catalog WHERE directory = ? ORDER BY file_path, line_number LIMIT ?'
  ).bind(dir, limit).all();

  return c.json(ok({
    directory: dir,
    functions: results.results || [],
    count: results.results?.length || 0,
  }, v, Date.now() - start));
});

// ── 404 ─────────────────────────────────────────────────────────────────────

app.all('*', (c) => {
  const v = c.env.WORKER_VERSION || '1.0.0';
  return c.json(err(`Route not found: ${c.req.method} ${new URL(c.req.url).pathname}`, 'ECHO_NOT_FOUND', v), 404);
});

// ── Error Handler ───────────────────────────────────────────────────────────

app.onError((e, c) => {
  const v = c.env.WORKER_VERSION || '1.0.0';
  log('error', `Unhandled: ${e.message}`, { stack: e.stack?.slice(0, 500) });
  return c.json(err('Internal server error', 'ECHO_INTERNAL_ERROR', v), 500);
});

// ── Utils ───────────────────────────────────────────────────────────────────

function safeJson(str: string | null | undefined, fallback: unknown): unknown {
  if (!str) return fallback;
  try { return JSON.parse(str); } catch { return fallback; }
}

// ── Export ───────────────────────────────────────────────────────────────────

export default {
  fetch: app.fetch,
  scheduled: handleScheduled,
};
