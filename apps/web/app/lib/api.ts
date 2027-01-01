import type {Confirmation} from "./monitor-editor";
export type Role = "OWNER" | "ADMIN" | "VIEWER";
export type Environment = "production" | "staging";
export type RunStatus =
  | "QUEUED"
  | "RUNNING"
  | "PASSED"
  | "FAILED"
  | "TIMED_OUT"
  | "INFRA_ERROR"
  | "CANCELLED";

export type SessionUser = {id: string; name: string; email: string};
export type WorkspaceMembership = {id: string; name: string; role: Role};
export type Me = {user: SessionUser; workspaces: WorkspaceMembership[]};

export type Workspace = {
  id: string;
  name: string;
  failures: number;
  recoveries: number;
  concurrency: number;
  min_minutes: number;
  mute_until: string | null;
  maintenance_start: string | null;
  maintenance_end: string | null;
};

export type Domain = {
  id: string;
  origin: string;
  kind: string;
  token: string;
  verified: boolean;
};

export type Store = {
  id: string;
  name: string;
  url: string;
  timezone: string;
  environment: Environment;
  active: boolean;
  domains: Domain[];
};

export type Journey = {
  confirmations?: Confirmation[];
  id: string;
  store_id: string;
  name: string;
  description: string;
  active: boolean;
  minutes: number | null;
  revision: number;
  definition: unknown;
  next_at: string | null;
};

export type Run = {
  engine?:string;
  correlation?:string|null;
  trigger_reason?:string|null;
  parent_id?:string|null;
  id: string;
  store_id: string;
  journey_id: string;
  revision: number;
  kind: string;
  status: RunStatus | string;
  queued_at: string;
  started_at: string | null;
  finished_at: string | null;
  duration_ms: number | null;
  error: string | null;
  step_id: string | null;
  message: string | null;
  attempts: number;
  device: string;
};

export type Incident = {
  id: string;
  store_id: string;
  journey_id: string;
  status: string;
  first_at: string;
  last_at: string;
  resolved_at: string | null;
  occurrences: number;
  step_id: string | null;
  error: string | null;
  ack_at: string | null;
};

export type ChannelKind = "SMTP" | "TELEGRAM" | "DISCORD";
export type Channel = {id: string; kind: ChannelKind | string; target: string};
export type Delivery = {
  id: string;
  kind: string;
  status: string;
  created_at: string;
  attempts: number;
  channel_id: string;
};
export type Secret = {id: string; name: string;origin?:string|null};
export type Member = {email: string; role: Role};

export type MetricSeriesPoint = {at: string; total: number | string; failed: number | string};
export type WorstJourney = {name: string; failed: number | string};

export type Metrics = {
  total: number | string;
  measured: number;
  workspace_open_incidents: number;
  success: number | string | null;
  availability: number | string | null;
  coverage: number | string | null;
  average: number | string | null;
  p95: number | string | null;
  active_stores: number | string;
  active_journeys: number | string;
  open_incidents: number | string;
  series: MetricSeriesPoint[];
  worst: WorstJourney[];
  browser_seconds: number | string;
  queue_ms: number | string | null;
  retries: number | string;
  bytes: number | string;
  captures: number | string;
};

export type Overview = {
  workspace: Workspace;
  stores: Store[];
  journeys: Journey[];
  runs: Run[];
  incidents: Incident[];
  channels: Channel[];
  deliveries: Delivery[];
  secrets: Secret[];
  members: Member[];
  metrics: Metrics;
  monitoring: Monitoring;
  consumption: Consumption;
};

export type OmissionReason = {reason: string; occurrences: number; slots: number};

export type MonitoringIndicator = {
  key: string;
  value: number | null;
  threshold: number;
  ok: boolean | null;
};

export type DimensionRun = {
  id: string;
  store_id: string;
  journey_id: string;
  kind: string;
  status: string;
  browser: string;
  engine: string;
  queued_at: string;
  duration_ms: number | null;
  attempts: number;
  steps: number;
  bytes: number;
  queue_ms: number;
  consumed_ms: number;
  acquisition_ms: number | null;
  reserved_ms: number;
};

export type DimensionGroup = {
  id: string;
  name: string;
  runs: number;
  browser: string;
  engine: string;
  consumed_ms: number;
  reserved_ms: number;
  queue_ms: number;
  duration_ms: number;
  attempts: number;
  steps: number;
  bytes: number;
  acquisition_ms: number;
};

export type Monitoring = {
  coverage: number | null;
  lag: {
    samples: number;
    p50: number | null;
    p95: number | null;
    p99: number | null;
  };
  queue: {
    depth: number;
    oldest_ms: number | null;
    claims: number;
    claimed_per_hour: number;
    claim_ms: {p50: number | null; p95: number | null};
  };
  leases: {expired: number};
  omissions: {
    missed: number;
    denied: number;
    invalid_configuration: number;
    other: number;
    reasons: OmissionReason[];
  };
  reservations: {pending: number; reserved_ms: number; consumed_ms: number};
  reliability: {
    terminal: number;
    infrastructure: number;
    internal: number | null;
    site: number | null;
  };
  thresholds: {
    coverage: number;
    lag_p95_ms: number;
    queue_depth: number;
    infrastructure_rate: number;
    expired_leases: number;
    basis: "indicator";
  };
  indicators: MonitoringIndicator[];
  dimensions: {
    engines: {engine:string;runs:number;p95_ms:number|null;http_requests:number;api_requests:number;browser_launches:number;transfer_bytes:number}[];
    runs: DimensionRun[];
    stores: DimensionGroup[];
    journeys: DimensionGroup[];
    workspace: Omit<DimensionGroup, "id" | "name">;
  };
};

export type Consumption = {
  network:Record<"HTTP"|"API",{limit:number;used:number;reserved:number;available:number}>;
  period_hours: number;
  warning: boolean;
  forecast: {runs: number; estimated_ms: number; period_hours: number};
  runs: {limit: number; used: number; available: number};
  ms: {limit: number; used: number; reserved: number; available: number};
  actual: {
    runs: number;
    browser_ms: number;
    queue_ms: number;
    retries: number;
    bytes: number;
    captures: number;
  };
  rates: {
    currency: string;
    per_run: number | null;
    per_thousand: number | null;
    basis: "estimated";
    invoiced: false;
  };
  estimated: {runs: number; browser_ms: number; cost: number | null};
};

export type AttemptStep = {
  engine?:string;
  reason?:string;
  warning?:boolean;
  steps?:AttemptStep[];
  id: string;
  durationMs: number;
  status: string;
  error?: string;
  url?: string;
  http?: number;
};
export type Attempt = {
  number: number;
  status: string;
  duration_ms: number | null;
  error: string | null;
  steps: AttemptStep[];
  diagnostics: string[];
};
export type Artifact = {id: string; step_id: string; bytes: number};
export type RunDetail = {
  related:Run[];
  usage?:{http_requests:number;api_requests:number;browser_ms:number;browser_launches:number;transfer_bytes:string};
  run: Run;
  definition: unknown;
  attempts: Attempt[];
  artifacts: Artifact[];
};
export type IncidentEvent = {kind: string; at: string; run_id: string | null};
export type IncidentDetail = {incident: Incident; events: IncidentEvent[]};

export type OverviewFilters = {
  engine?:string;
  days: 1 | 7 | 30;
  store: string;
  journey: string;
  status: string;
  page: number;
};

export const defaultFilters: OverviewFilters = {
  days: 7,
  store: "",
  journey: "",
  status: "",
  page: 1,
};

export class ApiError extends Error {
  readonly status: number;
  readonly payload: unknown;

  constructor(message: string, status: number, payload: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.payload = payload;
  }
}

function messageFromPayload(payload: unknown): string | null {
  if (typeof payload === "string" && payload.trim()) return payload;
  if (!payload || typeof payload !== "object") return null;
  const record = payload as Record<string, unknown>;
  for (const key of ["error", "message"]) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) return value;
    if (value && typeof value === "object") {
      const nested = value as Record<string, unknown>;
      if (typeof nested.message === "string" && nested.message.trim()) return nested.message;
    }
  }
  return null;
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body !== undefined && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  const response = await fetch(path, {
    ...init,
    headers,
    credentials: "include",
    cache: "no-store",
  });
  const text = await response.text();
  let payload: unknown = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = text;
    }
  }
  if (!response.ok) {
    throw new ApiError(
      messageFromPayload(payload) ?? `Request failed with status ${response.status}`,
      response.status,
      payload,
    );
  }
  return payload as T;
}

function post<T>(path: string, body?: unknown): Promise<T> {
  return api<T>(path, {
    method: "POST",
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

export function me(): Promise<Me> {
  return api<Me>("/api/me");
}

export function createWorkspace(name: string): Promise<{id: string}> {
  return post("/api/workspaces", {name});
}

export function overviewPath(workspaceId: string, filters: OverviewFilters): string {
  const params = new URLSearchParams();
  params.set("days", String(filters.days));
  if (filters.store) params.set("store", filters.store);
  if (filters.journey) params.set("journey", filters.journey);
  if (filters.status) params.set("status", filters.status);
  if (filters.engine) params.set("engine",filters.engine);
  params.set("page", String(filters.page));
  return `/api/w/${encodeURIComponent(workspaceId)}/overview?${params.toString()}`;
}

export function overview(
  workspaceId: string,
  filters: OverviewFilters,
  signal?: AbortSignal,
): Promise<Overview> {
  return api<Overview>(overviewPath(workspaceId, filters), {signal});
}

export type SettingsInput = {
  name: string;
  failures: number;
  recoveries: number;
  concurrency: number;
  minMinutes: number;
  muteUntil: string | null;
  maintenanceStart: string | null;
  maintenanceEnd: string | null;
};
export function saveSettings(workspaceId: string, input: SettingsInput): Promise<{ok: true}> {
  return post(`/api/w/${encodeURIComponent(workspaceId)}/settings`, input);
}

export function inviteMember(
  workspaceId: string,
  input: {email: string; role: "ADMIN" | "VIEWER"},
): Promise<{ok: true}> {
  return post(`/api/w/${encodeURIComponent(workspaceId)}/members`, input);
}

export type StoreInput = {
  name: string;
  url: string;
  timezone: string;
  environment: Environment;
  active: boolean;
  origins: string[];
  assets: string[];
};
export function saveStore(
  workspaceId: string,
  id: string | null,
  input: StoreInput,
): Promise<{id: string} | {ok: true}> {
  const path = id
    ? `/api/w/${encodeURIComponent(workspaceId)}/stores/${encodeURIComponent(id)}`
    : `/api/w/${encodeURIComponent(workspaceId)}/stores`;
  return post(path, input);
}
export function archiveStore(workspaceId: string, id: string): Promise<{ok: true}> {
  return post(`/api/w/${encodeURIComponent(workspaceId)}/stores/${encodeURIComponent(id)}/archive`);
}
export function verifyDomain(workspaceId: string, id: string): Promise<{ok: true}> {
  return post(`/api/w/${encodeURIComponent(workspaceId)}/domains/${encodeURIComponent(id)}/verify`);
}

export type JourneyInput = {
  confirmations?:Confirmation[];
  storeId: string;
  name: string;
  description: string;
  active: boolean;
  minutes: number | null;
  definition: unknown;
};
export function saveJourney(
  workspaceId: string,
  id: string | null,
  input: JourneyInput,
): Promise<{id: string} | {ok: true}> {
  const path = id
    ? `/api/w/${encodeURIComponent(workspaceId)}/journeys/${encodeURIComponent(id)}`
    : `/api/w/${encodeURIComponent(workspaceId)}/journeys`;
  return post(path, input);
}
export function runJourney(
  workspaceId: string,
  id: string,
  until?: string,
): Promise<{id: string}> {
  return post(`/api/w/${encodeURIComponent(workspaceId)}/journeys/${encodeURIComponent(id)}/run`, {
    ...(until ? {until} : {}),
  });
}
export function createSecret(
  workspaceId: string,
  input: {name: string; value: string;storeId?:string},
): Promise<{id: string}> {
  return post(`/api/w/${encodeURIComponent(workspaceId)}/secrets`, input);
}

export function runDetail(workspaceId: string, id: string): Promise<RunDetail> {
  return api<RunDetail>(
    `/api/w/${encodeURIComponent(workspaceId)}/runs/${encodeURIComponent(id)}`,
  );
}
export function cancelRun(workspaceId: string, id: string): Promise<{ok: true}> {
  return post(`/api/w/${encodeURIComponent(workspaceId)}/runs/${encodeURIComponent(id)}/cancel`);
}
export function artifactUrl(workspaceId: string, id: string): string {
  return `/api/w/${encodeURIComponent(workspaceId)}/artifacts/${encodeURIComponent(id)}`;
}

export function incidentDetail(workspaceId: string, id: string): Promise<IncidentDetail> {
  return api<IncidentDetail>(
    `/api/w/${encodeURIComponent(workspaceId)}/incidents/${encodeURIComponent(id)}`,
  );
}
export function acknowledgeIncident(workspaceId: string, id: string): Promise<{ok: true}> {
  return post(`/api/w/${encodeURIComponent(workspaceId)}/incidents/${encodeURIComponent(id)}/ack`);
}

export function createChannel(
  workspaceId: string,
  input: {kind: ChannelKind; target: string; token?: string},
): Promise<{id: string}> {
  return post(`/api/w/${encodeURIComponent(workspaceId)}/channels`, input);
}
export function testChannel(workspaceId: string, id: string): Promise<{ok: true}> {
  return post(`/api/w/${encodeURIComponent(workspaceId)}/channels/${encodeURIComponent(id)}/test`);
}

export type AuthUserInput = {name: string; email: string; password: string};
export function signUp(input: AuthUserInput): Promise<unknown> {
  return post("/api/auth/sign-up/email", input);
}
export function signIn(input: {email: string; password: string}): Promise<unknown> {
  return post("/api/auth/sign-in/email", input);
}
export function signOut(): Promise<unknown> {
  return post("/api/auth/sign-out");
}
export function requestPasswordReset(email: string): Promise<unknown> {
  const redirectTo = `${window.location.origin}/`;
  return post("/api/auth/request-password-reset", {email, redirectTo});
}
export function resetPassword(token: string, newPassword: string): Promise<unknown> {
  return post("/api/auth/reset-password", {token, newPassword});
}
export function updateProfile(name: string): Promise<unknown> {
  return post("/api/auth/update-user", {name});
}

export function isRunActive(status: string): boolean {
  return status === "QUEUED" || status === "RUNNING";
}
