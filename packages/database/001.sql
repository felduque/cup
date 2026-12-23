CREATE TABLE workspaces (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL,
 failures int NOT NULL DEFAULT 2 CHECK(failures BETWEEN 1 AND 10),
 recoveries int NOT NULL DEFAULT 2 CHECK(recoveries BETWEEN 1 AND 10),
 concurrency int NOT NULL DEFAULT 1 CHECK(concurrency BETWEEN 1 AND 4),
 min_minutes int NOT NULL DEFAULT 5 CHECK(min_minutes>=5),
 mute_until timestamptz, maintenance_start timestamptz, maintenance_end timestamptz,
 daily_runs int NOT NULL DEFAULT 500, max_bytes bigint NOT NULL DEFAULT 104857600,
 daily_seconds int NOT NULL DEFAULT 3600
);
CREATE TABLE members (
 workspace_id uuid REFERENCES workspaces, user_id text REFERENCES "user"(id),
 role text NOT NULL CHECK(role IN ('OWNER','ADMIN','VIEWER')), PRIMARY KEY(workspace_id,user_id)
);
CREATE INDEX members_user ON members(user_id);
CREATE TABLE stores (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL REFERENCES workspaces,
 name text NOT NULL,url text NOT NULL,timezone text NOT NULL, environment text NOT NULL CHECK(environment IN ('production','staging')),
 active boolean NOT NULL, archived boolean NOT NULL DEFAULT false, UNIQUE(workspace_id,id)
);
CREATE TABLE domains (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),store_id uuid NOT NULL REFERENCES stores,
 origin text NOT NULL,kind text NOT NULL CHECK(kind IN ('interaction','asset')),
 token text NOT NULL DEFAULT ('crp-'||gen_random_uuid()),verified_at timestamptz,
 UNIQUE(store_id,origin)
);
CREATE TABLE journeys (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, store_id uuid NOT NULL,
 name text NOT NULL,description text NOT NULL,active boolean NOT NULL, revision int NOT NULL DEFAULT 1,
 FOREIGN KEY(workspace_id,store_id) REFERENCES stores(workspace_id,id), UNIQUE(workspace_id,id)
);
CREATE TABLE versions (
 journey_id uuid NOT NULL REFERENCES journeys, revision int NOT NULL,definition jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(journey_id,revision)
);
CREATE TABLE schedules (
 journey_id uuid PRIMARY KEY REFERENCES journeys, minutes int NOT NULL CHECK(minutes IN (5,15,30,60,360,720,1440)), next_at timestamptz NOT NULL
);
CREATE INDEX due ON schedules(next_at);
CREATE TABLE executions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL,store_id uuid NOT NULL,
 journey_id uuid NOT NULL,revision int NOT NULL,kind text NOT NULL CHECK(kind IN ('MANUAL','SCHEDULED','PREVIEW')),
 status text NOT NULL DEFAULT 'QUEUED' CHECK(status IN ('QUEUED','RUNNING','PASSED','FAILED','CANCELLED','TIMED_OUT','INFRA_ERROR')),
 queued_at timestamptz NOT NULL DEFAULT now(),started_at timestamptz,finished_at timestamptz,duration_ms int,
 browser text NOT NULL DEFAULT 'Chromium',device text NOT NULL, until_id text, snapshot jsonb NOT NULL,
 attempts int NOT NULL DEFAULT 0, error text,step_id text,message text,lease_until timestamptz,claim uuid,
 cancel boolean NOT NULL DEFAULT false, request_key uuid,
 FOREIGN KEY(workspace_id,journey_id) REFERENCES journeys(workspace_id,id),
 FOREIGN KEY(workspace_id,store_id) REFERENCES stores(workspace_id,id),
 FOREIGN KEY(journey_id,revision) REFERENCES versions, UNIQUE(workspace_id,request_key)
);
CREATE UNIQUE INDEX one_live ON executions(journey_id) WHERE status IN ('QUEUED','RUNNING');
CREATE INDEX history ON executions(workspace_id,queued_at DESC);
CREATE INDEX waiting ON executions(status,queued_at) WHERE status IN ('QUEUED','RUNNING');
CREATE TABLE attempts (
 run_id uuid REFERENCES executions ON DELETE CASCADE,number int NOT NULL,status text NOT NULL,
 duration_ms int NOT NULL,error text,steps jsonb NOT NULL,diagnostics jsonb NOT NULL, PRIMARY KEY(run_id,number)
);
CREATE TABLE artifacts (
 id uuid PRIMARY KEY,run_id uuid NOT NULL REFERENCES executions,step_id text NOT NULL,
 attempt int NOT NULL,bytes int NOT NULL,expires_at timestamptz NOT NULL
);
CREATE INDEX artifact_expiry ON artifacts(expires_at);
CREATE INDEX artifact_run ON artifacts(run_id);
CREATE TABLE usage (
 run_id uuid PRIMARY KEY REFERENCES executions ON DELETE CASCADE, workspace_id uuid NOT NULL REFERENCES workspaces,
 browser_ms int NOT NULL DEFAULT 0,queue_ms int NOT NULL, retries int NOT NULL DEFAULT 0,
 bytes int NOT NULL DEFAULT 0,captures int NOT NULL DEFAULT 0
);
CREATE TABLE incidents (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),workspace_id uuid NOT NULL,store_id uuid NOT NULL REFERENCES stores,
 journey_id uuid NOT NULL, status text NOT NULL CHECK(status IN ('SUSPECT','OPEN','RECOVERING','RESOLVED','DISMISSED')),
 first_at timestamptz NOT NULL DEFAULT now(),last_at timestamptz NOT NULL DEFAULT now(),resolved_at timestamptz,
 occurrences int NOT NULL DEFAULT 1, successes int NOT NULL DEFAULT 0,step_id text,error text NOT NULL,ack_at timestamptz,
 FOREIGN KEY(workspace_id,journey_id) REFERENCES journeys(workspace_id,id)
);
CREATE UNIQUE INDEX one_incident ON incidents(journey_id) WHERE status IN ('SUSPECT','OPEN','RECOVERING');
CREATE INDEX incident_history ON incidents(workspace_id,first_at DESC);
CREATE TABLE events (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,incident_id uuid NOT NULL REFERENCES incidents,
 kind text NOT NULL,at timestamptz NOT NULL DEFAULT now(),run_id uuid REFERENCES executions ON DELETE SET NULL
);
CREATE INDEX timeline ON events(incident_id,at);
CREATE TABLE channels (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),workspace_id uuid NOT NULL REFERENCES workspaces,kind text NOT NULL,
 target text NOT NULL,token text, UNIQUE(workspace_id,kind,target)
);
CREATE TABLE deliveries (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),channel_id uuid NOT NULL REFERENCES channels, kind text NOT NULL,
 status text NOT NULL DEFAULT 'QUEUED',created_at timestamptz NOT NULL DEFAULT now(),attempts int NOT NULL DEFAULT 0,
 next_at timestamptz NOT NULL DEFAULT now(), body text NOT NULL, dedupe text NOT NULL, claim uuid,
 UNIQUE(channel_id,dedupe)
);
CREATE INDEX delivery_due ON deliveries(next_at) WHERE status='QUEUED';
CREATE TABLE secrets (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),workspace_id uuid NOT NULL REFERENCES workspaces,
 name text NOT NULL,value text NOT NULL, UNIQUE(workspace_id,name)
);
CREATE TABLE audit (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,workspace_id uuid NOT NULL REFERENCES workspaces,
 actor text NOT NULL,action text NOT NULL,at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE workers (id uuid PRIMARY KEY, seen timestamptz NOT NULL, rss bigint NOT NULL);
