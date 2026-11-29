-- tier2-agent schema. One deployment is one workspace; every agent-owned row
-- carries agent_id. Timestamps are epoch milliseconds.

CREATE TABLE users (
  id                    TEXT PRIMARY KEY,
  email                 TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name                  TEXT NOT NULL DEFAULT '',
  password_hash         TEXT,
  role                  TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'admin', 'member')),
  must_change_password  INTEGER NOT NULL DEFAULT 0,
  created_at            INTEGER NOT NULL
);

CREATE TABLE user_sessions (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL,
  revoked_at  INTEGER
);
CREATE INDEX user_sessions_user_idx ON user_sessions (user_id);

CREATE TABLE settings (
  key    TEXT PRIMARY KEY,
  value  TEXT NOT NULL
);

CREATE TABLE agents (
  id                 TEXT PRIMARY KEY,
  name               TEXT NOT NULL,
  emoji              TEXT NOT NULL DEFAULT '🤖',
  description        TEXT NOT NULL DEFAULT '',
  persona            TEXT NOT NULL DEFAULT '',
  model              TEXT NOT NULL,
  thinking_level     TEXT NOT NULL DEFAULT 'medium',
  sandbox            TEXT NOT NULL DEFAULT 'none' CHECK (sandbox IN ('none', 'cloudflare', 'e2b')),
  tools_json         TEXT NOT NULL DEFAULT '[]',
  timezone           TEXT NOT NULL DEFAULT 'UTC',
  budget_tool_calls  INTEGER NOT NULL DEFAULT 60,
  budget_minutes     INTEGER NOT NULL DEFAULT 30,
  template           TEXT,
  enabled            INTEGER NOT NULL DEFAULT 1,
  created_at         INTEGER NOT NULL,
  updated_at         INTEGER NOT NULL
);

-- Sealed with SECRET_KEY (packages/security/src/secret-box.ts). Never returned by the API.
CREATE TABLE agent_secrets (
  agent_id    TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL,
  ciphertext  TEXT NOT NULL,
  iv          TEXT NOT NULL,
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (agent_id, kind)
);

CREATE TABLE slack_channels (
  agent_id       TEXT PRIMARY KEY REFERENCES agents(id) ON DELETE CASCADE,
  team_id        TEXT,
  team_name      TEXT,
  bot_user_id    TEXT,
  status         TEXT NOT NULL DEFAULT 'pending',
  last_event_at  INTEGER,
  updated_at     INTEGER NOT NULL
);

CREATE TABLE slack_events (
  event_id     TEXT PRIMARY KEY,
  received_at  INTEGER NOT NULL
);

CREATE TABLE memory_files (
  agent_id    TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  path        TEXT NOT NULL,
  content     TEXT NOT NULL DEFAULT '',
  updated_at  INTEGER NOT NULL,
  updated_by  TEXT,
  PRIMARY KEY (agent_id, path)
);

-- One row per fact so each can be approved, edited or rejected on its own.
-- status is decided by code from what the session read, never by the model.
CREATE TABLE memory_facts (
  id               TEXT PRIMARY KEY,
  agent_id         TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  content          TEXT NOT NULL,
  content_hash     TEXT NOT NULL,
  source           TEXT NOT NULL DEFAULT '',
  provenance_json  TEXT NOT NULL DEFAULT '{}',
  status           TEXT NOT NULL CHECK (status IN ('approved', 'proposed', 'rejected')),
  created_at       INTEGER NOT NULL,
  reviewed_by      TEXT,
  reviewed_at      INTEGER,
  UNIQUE (agent_id, content_hash)
);
CREATE INDEX memory_facts_agent_status_idx ON memory_facts (agent_id, status, created_at);

CREATE TABLE skills (
  agent_id      TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  description   TEXT NOT NULL,
  instructions  TEXT NOT NULL,
  enabled       INTEGER NOT NULL DEFAULT 1,
  updated_at    INTEGER NOT NULL,
  PRIMARY KEY (agent_id, name)
);

CREATE TABLE connectors (
  id          TEXT PRIMARY KEY,
  agent_id    TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  url         TEXT NOT NULL,
  auth_type   TEXT NOT NULL CHECK (auth_type IN ('none', 'headers', 'oauth')),
  ciphertext  TEXT,
  iv          TEXT,
  status      TEXT NOT NULL DEFAULT 'pending',
  last_error  TEXT,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  UNIQUE (agent_id, name)
);

CREATE TABLE connector_tools (
  connector_id       TEXT NOT NULL REFERENCES connectors(id) ON DELETE CASCADE,
  name               TEXT NOT NULL,
  description        TEXT NOT NULL DEFAULT '',
  input_schema_json  TEXT NOT NULL DEFAULT '{}',
  PRIMARY KEY (connector_id, name)
);

CREATE TABLE oauth_states (
  state         TEXT PRIMARY KEY,
  connector_id  TEXT NOT NULL REFERENCES connectors(id) ON DELETE CASCADE,
  payload_json  TEXT NOT NULL,
  created_at    INTEGER NOT NULL
);

CREATE TABLE schedules (
  id            TEXT PRIMARY KEY,
  agent_id      TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  name          TEXT NOT NULL DEFAULT '',
  prompt        TEXT NOT NULL,
  cron          TEXT,
  run_at        INTEGER,
  timezone      TEXT NOT NULL DEFAULT 'UTC',
  target_json   TEXT NOT NULL DEFAULT '{}',
  status        TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'running', 'done')),
  next_run_at   INTEGER,
  lease_until   INTEGER,
  last_run_at   INTEGER,
  last_status   TEXT,
  last_error    TEXT,
  run_count     INTEGER NOT NULL DEFAULT 0,
  created_by    TEXT,
  created_via   TEXT NOT NULL DEFAULT 'console',
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);
CREATE INDEX schedules_due_idx ON schedules (status, next_run_at);
CREATE INDEX schedules_agent_idx ON schedules (agent_id);

CREATE TABLE sessions (
  id              TEXT PRIMARY KEY,
  agent_id        TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  channel         TEXT NOT NULL,
  title           TEXT NOT NULL DEFAULT '',
  started_by      TEXT,
  started_at      INTEGER NOT NULL,
  last_active_at  INTEGER NOT NULL,
  turns           INTEGER NOT NULL DEFAULT 0,
  tokens_in       INTEGER NOT NULL DEFAULT 0,
  tokens_out      INTEGER NOT NULL DEFAULT 0,
  cost_usd        REAL NOT NULL DEFAULT 0,
  status          TEXT NOT NULL DEFAULT 'idle',
  last_error      TEXT
);
CREATE INDEX sessions_agent_idx ON sessions (agent_id, last_active_at DESC);
CREATE INDEX sessions_recent_idx ON sessions (last_active_at DESC);

CREATE TABLE api_keys (
  id            TEXT PRIMARY KEY,
  agent_id      TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  key_hash      TEXT NOT NULL UNIQUE,
  prefix        TEXT NOT NULL,
  created_by    TEXT,
  created_at    INTEGER NOT NULL,
  last_used_at  INTEGER,
  revoked_at    INTEGER
);
