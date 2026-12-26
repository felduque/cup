-- Keep one additive fact per run. Time, scope, usage and percentiles
-- remain authoritative on the original rows. Block writes during backfill.
LOCK TABLE executions, attempts IN SHARE ROW EXCLUSIVE MODE;
CREATE TABLE dashboard_steps (
  run_id uuid PRIMARY KEY REFERENCES executions(id) ON DELETE CASCADE,
  total bigint NOT NULL CHECK (total >= 0)
);

CREATE VIEW dashboard_step_drift AS
WITH source AS (
  SELECT run_id, sum(jsonb_array_length(steps)) AS expected
  FROM attempts GROUP BY run_id
)
SELECT run_id, coalesce(expected,0) AS expected, coalesce(total,0) AS recorded
FROM source FULL JOIN dashboard_steps USING (run_id)
WHERE coalesce(expected,0) <> coalesce(total,0);

CREATE FUNCTION maintain_dashboard_steps() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    -- A cascading run deletion may already have removed the summary.
    UPDATE dashboard_steps SET total=total-jsonb_array_length(OLD.steps)
    WHERE run_id=OLD.run_id;
  END IF;
  IF TG_OP <> 'DELETE' THEN
    INSERT INTO dashboard_steps(run_id,total)
    VALUES (NEW.run_id,jsonb_array_length(NEW.steps))
    ON CONFLICT (run_id) DO UPDATE SET total=dashboard_steps.total+excluded.total;
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER attempt_step_count
AFTER INSERT OR DELETE OR UPDATE OF steps,run_id ON attempts
FOR EACH ROW EXECUTE FUNCTION maintain_dashboard_steps();

INSERT INTO dashboard_steps(run_id,total)
SELECT run_id,sum(jsonb_array_length(steps)) FROM attempts GROUP BY run_id;
