-- =============================================================================
-- Echo Tool Discovery — Unified tool/service index
-- =============================================================================

-- Tools registry: every capability in the ECHO ecosystem
CREATE TABLE IF NOT EXISTS tools (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  subcategory TEXT,
  description TEXT NOT NULL,
  provider TEXT NOT NULL,
  endpoint TEXT,
  method TEXT DEFAULT 'POST',
  auth_required INTEGER DEFAULT 1,
  input_schema TEXT DEFAULT '{}',
  output_schema TEXT DEFAULT '{}',
  tags TEXT DEFAULT '[]',
  tier TEXT DEFAULT 'free',
  rate_limit INTEGER DEFAULT 60,
  avg_latency_ms REAL DEFAULT 0,
  success_rate REAL DEFAULT 1.0,
  popularity_score REAL DEFAULT 0,
  examples TEXT DEFAULT '[]',
  status TEXT DEFAULT 'active',
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX idx_tools_category ON tools(category);
CREATE INDEX idx_tools_provider ON tools(provider);
CREATE INDEX idx_tools_tier ON tools(tier);
CREATE INDEX idx_tools_popularity ON tools(popularity_score DESC);

-- Tool combinations: recommended tool chains
CREATE TABLE IF NOT EXISTS tool_chains (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  tools TEXT NOT NULL,
  category TEXT NOT NULL,
  use_case TEXT NOT NULL,
  popularity INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now'))
);

-- Tool usage tracking
CREATE TABLE IF NOT EXISTS tool_usage (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tool_id TEXT NOT NULL,
  tenant_id TEXT,
  latency_ms REAL,
  success INTEGER DEFAULT 1,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX idx_usage_tool ON tool_usage(tool_id, created_at DESC);

-- Tool reviews
CREATE TABLE IF NOT EXISTS tool_reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tool_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  rating INTEGER NOT NULL CHECK(rating BETWEEN 1 AND 5),
  comment TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  UNIQUE(tool_id, tenant_id)
);
CREATE INDEX idx_reviews_tool ON tool_reviews(tool_id);

-- Categories
CREATE TABLE IF NOT EXISTS categories (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  icon TEXT,
  parent_id TEXT,
  tool_count INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now'))
);

-- Seed categories
INSERT OR IGNORE INTO categories (id, name, description) VALUES
  ('engines', 'Intelligence Engines', '2,660+ domain-specific AI reasoning engines'),
  ('engines.tax', 'Tax Engines', 'Federal/state tax law, IRC, CFR, case law reasoning'),
  ('engines.legal', 'Legal Engines', 'Contract analysis, case law research, compliance'),
  ('engines.landman', 'Landman Engines', 'Title examination, chain of title, mineral rights'),
  ('engines.oilfield', 'Oilfield Engines', 'Drilling, completions, production optimization'),
  ('engines.medical', 'Medical Engines', 'Clinical analysis, drug interactions, diagnostics'),
  ('engines.financial', 'Financial Engines', 'Valuation, risk analysis, portfolio optimization'),
  ('engines.cyber', 'Cybersecurity Engines', 'Threat analysis, vulnerability assessment, OSINT'),
  ('knowledge', 'Knowledge Forge', 'Document search, semantic retrieval, categorized knowledge'),
  ('brain', 'Shared Brain', 'Cross-session memory, semantic search, context retrieval'),
  ('voice', 'Voice & Audio', 'TTS, STT, voice cloning, emotion detection'),
  ('bots', 'Bot Factory', '29 bot templates across 8 platforms'),
  ('scrapers', 'Scraper Orchestrator', '23 scraper templates for web, gov, social data'),
  ('search', 'Unified Search', 'FTS5 + semantic + graph search across all data'),
  ('auth', 'Auth & Identity', 'Multi-tenant API keys, JWT, usage tracking'),
  ('vault', 'Credential Vault', 'Secure credential storage and retrieval'),
  ('workers', 'Worker Proxy', 'Call any ECHO Worker through the gateway'),
  ('ai', 'AI Models', '10 LoRA adapters, 29 LLM workers, multi-model orchestration'),
  ('graph', 'GraphRAG', '312K nodes, 3.3M edges, knowledge graph traversal'),
  ('monitoring', 'Monitoring & Alerts', 'Uptime, performance, security monitoring');

-- Seed tool chains
INSERT OR IGNORE INTO tool_chains (id, name, description, tools, category, use_case) VALUES
  ('chain-tax-analysis', 'Tax Analysis Pipeline', 'Full tax position analysis with engine + knowledge + brain context', '["engine.query:tax", "knowledge.search:tax", "brain.context"]', 'tax', 'Analyze a tax position with doctrine-backed reasoning, supporting documents, and historical context'),
  ('chain-title-search', 'Title Investigation Chain', 'Complete title chain from deed lookup to gap analysis', '["engine.query:landman", "scraper.county-records", "ai.titlehound", "knowledge.search:legal"]', 'landman', 'Run a chain-of-title investigation with AI-powered gap detection'),
  ('chain-lead-gen', 'Lead Generation Pipeline', 'Identify, enrich, and engage leads across platforms', '["scraper.linkedin", "bot.linkedin", "brain.ingest", "bot.email-automation"]', 'sales', 'Automated lead discovery, enrichment, and outreach'),
  ('chain-content-factory', 'Content Factory', 'Generate, A/B test, and publish content across platforms', '["ai.chat", "bot.x-bot", "bot.linkedin", "bot.telegram"]', 'marketing', 'Multi-platform content generation with A/B testing and analytics'),
  ('chain-security-audit', 'Security Audit Pipeline', 'Comprehensive security assessment with threat intel', '["engine.query:cyber", "scraper.darkweb", "knowledge.search:security", "bot.security-alert"]', 'security', 'Automated security scanning with dark web monitoring and alerting'),
  ('chain-market-intel', 'Market Intelligence', 'Real-time market data collection and analysis', '["scraper.news", "scraper.social-twitter", "engine.query:financial", "bot.price-alert"]', 'finance', 'Aggregate market data, analyze sentiment, and trigger alerts'),
  ('chain-doc-processing', 'Document Processing', 'Extract, analyze, and index documents', '["knowledge.ingest", "engine.query:legal", "brain.ingest", "search.unified"]', 'documents', 'Full document lifecycle from ingestion to searchable knowledge'),
  ('chain-voice-agent', 'Voice AI Agent', 'Complete voice conversation pipeline', '["voice.stt", "ai.chat", "voice.emotion-detect", "voice.tts"]', 'voice', 'Bidirectional voice AI with emotion-aware responses');
