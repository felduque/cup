-- Expand only. Stop old claimants before changing the slot discipline.
ALTER TABLE workspaces
  ADD COLUMN period_hours int NOT NULL DEFAULT 24 CHECK (period_hours BETWEEN 1 AND 168),
  ADD COLUMN estimate_ms int NOT NULL DEFAULT 10000 CHECK (estimate_ms BETWEEN 1 AND 120000),
  ADD COLUMN queue_limit int NOT NULL DEFAULT 100 CHECK (queue_limit BETWEEN 1 AND 10000),
  ADD COLUMN last_dispatch timestamptz,
  ADD COLUMN last_claim timestamptz;
ALTER TABLE stores ADD COLUMN slot_limit int NOT NULL DEFAULT 1 CHECK (slot_limit BETWEEN 1 AND 4);
ALTER TABLE schedules ADD COLUMN invalid_revision int;
ALTER TABLE executions
  ADD COLUMN owner_id uuid,
  ADD COLUMN owner_slot int,
  ADD COLUMN fleet_slot int,
  ADD COLUMN reserved_ms int NOT NULL DEFAULT 0 CHECK (reserved_ms >= 0),
  ADD COLUMN acquisition_ms int,
  ADD COLUMN lease_expired boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX active_fleet_slot ON executions(fleet_slot) WHERE status='RUNNING';
CREATE UNIQUE INDEX active_owner_slot ON executions(owner_id,owner_slot) WHERE status='RUNNING';
CREATE INDEX expired_claims ON executions(lease_until) WHERE status='RUNNING';
CREATE INDEX tenant_waiting ON executions(workspace_id,queued_at) WHERE status='QUEUED';
CREATE TABLE fleet_slots (slot int PRIMARY KEY);
INSERT INTO fleet_slots SELECT generate_series(1,256);

-- Intent must be recordable even when the referenced version is missing.
-- Executions retain their strict FK; occurrences preserve the requested number.
CREATE TABLE occurrences (
  workspace_id uuid NOT NULL, journey_id uuid NOT NULL, revision int NOT NULL,
  intended_at timestamptz NOT NULL, recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  minutes int NOT NULL CHECK(minutes>0), slot_count int NOT NULL DEFAULT 1 CHECK(slot_count > 0),
  execution_id uuid UNIQUE REFERENCES executions ON DELETE SET NULL,
  reason text CHECK(reason IN ('MISSED','SKIPPED','QUOTA_EXCEEDED','CAPACITY_EXCEEDED',
    'INVALID_CONFIGURATION','VERIFICATION_EXPIRED','MAINTENANCE','OVERLAP')),
  PRIMARY KEY(journey_id,intended_at),
  FOREIGN KEY(workspace_id,journey_id) REFERENCES journeys(workspace_id,id)
);
CREATE INDEX occurrence_history ON occurrences(workspace_id,intended_at DESC);
ALTER TABLE workers
  ADD COLUMN role text NOT NULL DEFAULT 'execution',
  ADD COLUMN state text NOT NULL DEFAULT 'ready',
  ADD COLUMN capacity int NOT NULL DEFAULT 1,
  ADD COLUMN occupied int NOT NULL DEFAULT 0,
  ADD COLUMN protocol int NOT NULL DEFAULT 1,
  ADD COLUMN capabilities text[] NOT NULL DEFAULT ARRAY['BROWSER'],
  ADD COLUMN region text,
  ADD COLUMN last_success timestamptz;

-- Reservations share the execution identity. No second debit or release write.
CREATE VIEW workspace_budget AS
SELECT w.id workspace_id, w.period_hours, w.estimate_ms, w.daily_runs run_limit,
  w.daily_seconds::bigint*1000 limit_ms, w.queue_limit,
  totals.used_runs, totals.used_ms, totals.pending_ms, totals.pending_count, totals.queued
FROM workspaces w CROSS JOIN LATERAL (
  SELECT count(*) FILTER (WHERE e.queued_at>=p.start_at) used_runs,
    coalesce(sum(u.browser_ms) FILTER (WHERE e.queued_at>=p.start_at),0) used_ms,
    coalesce(sum(greatest(0,e.reserved_ms-coalesce(u.browser_ms,0)))
      FILTER (WHERE e.status IN ('QUEUED','RUNNING')),0) pending_ms,
    count(*) FILTER (WHERE e.status IN ('QUEUED','RUNNING')) pending_count,
    count(*) FILTER (WHERE e.status='QUEUED') queued
  FROM executions e LEFT JOIN usage u ON u.run_id=e.id
  CROSS JOIN LATERAL (SELECT date_bin(make_interval(hours=>w.period_hours),
    now(),timestamptz '1970-01-01 00:00:00+00') start_at) p
  WHERE e.workspace_id=w.id AND (e.queued_at>=p.start_at OR e.status IN ('QUEUED','RUNNING'))
) totals;
