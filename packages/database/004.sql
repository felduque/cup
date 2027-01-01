-- Existing executions are Browser-only. No historical definition is rewritten.
ALTER TABLE executions
  ADD COLUMN IF NOT EXISTS engine text NOT NULL DEFAULT 'BROWSER'
    CHECK (engine IN ('BROWSER','HTTP','API','HYBRID')),
  ADD COLUMN IF NOT EXISTS reserved_http int NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS reserved_api int NOT NULL DEFAULT 0;
ALTER TABLE usage
  ADD COLUMN IF NOT EXISTS http_requests int NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS api_requests int NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS http_ms int NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS api_ms int NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS transfer_bytes bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS browser_launches int NOT NULL DEFAULT 0;
ALTER TABLE workspaces
  ADD COLUMN IF NOT EXISTS http_limit int NOT NULL DEFAULT 10000 CHECK (http_limit>=0),
  ADD COLUMN IF NOT EXISTS api_limit int NOT NULL DEFAULT 10000 CHECK (api_limit>=0);
ALTER TABLE secrets ADD COLUMN IF NOT EXISTS origin text;
ALTER TABLE schedules DROP CONSTRAINT IF EXISTS schedules_minutes_check;
ALTER TABLE schedules ADD CONSTRAINT schedules_minutes_check
  CHECK (minutes IN (1,2,5,10,15,30,60,360,720,1440));
ALTER TABLE workspaces DROP CONSTRAINT IF EXISTS workspaces_min_minutes_check;
ALTER TABLE workspaces ADD CONSTRAINT workspaces_min_minutes_check CHECK (min_minutes>=1);
-- Disjoint fleet slot ranges retain the existing live-claim unique indexes.
INSERT INTO fleet_slots SELECT generate_series(257,1024) ON CONFLICT DO NOTHING;
CREATE INDEX IF NOT EXISTS waiting_by_engine ON executions(engine,workspace_id,queued_at)
  WHERE status='QUEUED';
