ALTER TABLE versions ADD COLUMN IF NOT EXISTS confirmations jsonb NOT NULL DEFAULT '[]';
ALTER TABLE executions DROP CONSTRAINT IF EXISTS executions_kind_check;
ALTER TABLE executions ADD CONSTRAINT executions_kind_check
  CHECK (kind IN ('MANUAL','SCHEDULED','PREVIEW','DERIVED'));
ALTER TABLE executions
  ADD COLUMN IF NOT EXISTS segment_engine text,
  ADD COLUMN IF NOT EXISTS segment_slot int,
  ADD COLUMN IF NOT EXISTS segment_owner_slot int,
  ADD COLUMN IF NOT EXISTS parent_id uuid,
  ADD COLUMN IF NOT EXISTS root_id uuid,
  ADD COLUMN IF NOT EXISTS trigger_reason text,
  ADD COLUMN IF NOT EXISTS depth int NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS depth_limit int NOT NULL DEFAULT 3,
  ADD COLUMN IF NOT EXISTS chain_deadline timestamptz,
  ADD COLUMN IF NOT EXISTS correlation text;
CREATE UNIQUE INDEX IF NOT EXISTS one_confirmation ON executions(root_id,journey_id) WHERE root_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS children ON executions(workspace_id,parent_id) WHERE parent_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS confirmation_cooldown ON executions(journey_id,queued_at) WHERE kind='DERIVED';
CREATE UNIQUE INDEX IF NOT EXISTS segment_capacity ON executions(segment_slot) WHERE status='RUNNING';
CREATE UNIQUE INDEX IF NOT EXISTS local_segment_capacity ON executions(owner_id,segment_owner_slot) WHERE status='RUNNING';
