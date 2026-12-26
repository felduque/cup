-- Execute inside one READ COMMITTED transaction during a maintenance window.
LOCK TABLE executions, attempts, dashboard_steps IN SHARE ROW EXCLUSIVE MODE;
DELETE FROM dashboard_steps;
INSERT INTO dashboard_steps(run_id,total)
SELECT run_id,sum(jsonb_array_length(steps)) FROM attempts GROUP BY run_id;
DO $$
BEGIN
  IF EXISTS (SELECT FROM dashboard_step_drift) THEN
    RAISE EXCEPTION 'Dashboard step reconciliation failed';
  END IF;
END;
$$;
