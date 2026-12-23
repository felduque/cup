"use client";

import {useState, type ReactNode} from "react";

export type Tone = "neutral" | "accent" | "ok" | "warn" | "bad" | "info";

export function statusTone(status: string): Tone {
  switch (status) {
    case "PASSED":
    case "RESOLVED":
    case "VERIFIED":
    case "DELIVERED":
    case "SENT":
    case "SUCCESS":
    case "ACTIVE":
      return "ok";
    case "FAILED":
    case "INFRA_ERROR":
    case "TIMED_OUT":
    case "ERROR":
    case "OPEN":
    case "FAILURE":
      return "bad";
    case "RUNNING":
    case "QUEUED":
    case "PENDING":
      return "warn";
    case "CANCELLED":
    case "INACTIVE":
    case "DISABLED":
      return "neutral";
    default:
      return "info";
  }
}

export function Badge({
  children,
  tone = "neutral",
}: {
  children: ReactNode;
  tone?: Tone;
}) {
  return <span className={`badge badge-${tone}`}>{children}</span>;
}

export function StatusBadge({status, label}: {status: string; label?: string}) {
  return <Badge tone={statusTone(status)}>{label ?? status}</Badge>;
}

export function Brand({
  name = "Commerce Reliability",
  tagline,
}: {
  name?: string;
  tagline?: string;
}) {
  return (
    <div className="brand">
      <span className="brand-mark" aria-hidden="true">
        <Icon name="shield" size={20} />
      </span>
      <span className="brand-copy">
        <span className="brand-name">{name}</span>
        {tagline ? <span className="brand-tagline">{tagline}</span> : null}
      </span>
    </div>
  );
}

export function PageHeader({
  eyebrow,
  title,
  description,
  actions,
}: {
  eyebrow?: string;
  title: string;
  description?: string;
  actions?: ReactNode;
}) {
  return (
    <header className="page-header">
      <div className="page-header-copy">
        {eyebrow ? <p className="eyebrow">{eyebrow}</p> : null}
        <h1>{title}</h1>
        {description ? <p className="page-description">{description}</p> : null}
      </div>
      {actions ? <div className="page-actions">{actions}</div> : null}
    </header>
  );
}

export function Card({
  title,
  description,
  actions,
  children,
  className = "",
  as = "section",
}: {
  title?: string;
  description?: string;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  as?: "section" | "article" | "div";
}) {
  const Tag = as;
  return (
    <Tag className={`card ${className}`.trim()}>
      {title || description || actions ? (
        <div className="card-head">
          <div>
            {title ? <h2>{title}</h2> : null}
            {description ? <p>{description}</p> : null}
          </div>
          {actions ? <div className="card-actions">{actions}</div> : null}
        </div>
      ) : null}
      {children}
    </Tag>
  );
}

export function Stat({
  label,
  value,
  hint,
  tone = "neutral",
  meta,
}: {
  label: string;
  value: ReactNode;
  hint?: string;
  tone?: Tone;
  meta?: ReactNode;
}) {
  return (
    <article className={`stat stat-${tone}`}>
      <p className="stat-label">{label}</p>
      <p className="stat-value">{value}</p>
      {meta ? <div className="stat-meta">{meta}</div> : null}
      {hint ? <p className="stat-hint">{hint}</p> : null}
    </article>
  );
}

export function EmptyState({
  title,
  description,
  actions,
  compact = false,
}: {
  title: string;
  description?: string;
  actions?: ReactNode;
  compact?: boolean;
}) {
  return (
    <div className={`empty ${compact ? "empty-compact" : ""}`.trim()}>
      <div className="empty-mark" aria-hidden="true">
        <Icon name="spark" />
      </div>
      <h3>{title}</h3>
      {description ? <p>{description}</p> : null}
      {actions ? <div className="empty-actions">{actions}</div> : null}
    </div>
  );
}

export function ErrorState({
  title,
  message,
  onRetry,
  retryLabel = "Try again",
}: {
  title: string;
  message?: string;
  onRetry?: () => void;
  retryLabel?: string;
}) {
  return (
    <div className="error-state" role="alert">
      <div className="error-mark" aria-hidden="true">
        <Icon name="alert" />
      </div>
      <div>
        <h3>{title}</h3>
        {message ? <p>{message}</p> : null}
        {onRetry ? (
          <button type="button" className="btn btn-secondary btn-small" onClick={onRetry}>
            <Icon name="refresh" />
            {retryLabel}
          </button>
        ) : null}
      </div>
    </div>
  );
}

export function LoadingState({label, rows = 3}: {label: string; rows?: number}) {
  return (
    <div className="loading-state" aria-busy="true" aria-label={label} role="status">
      <span className="visually-hidden">{label}</span>
      <div className="skeleton skeleton-title" />
      <div className="skeleton-grid">
        {Array.from({length: rows}, (_, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: static fixed-size skeleton placeholders never reorder
          <div className="skeleton skeleton-card" key={index} />
        ))}
      </div>
    </div>
  );
}

export function Notice({
  tone = "info",
  title,
  children,
}: {
  tone?: Tone;
  title?: string;
  children: ReactNode;
}) {
  return (
    <div className={`notice notice-${tone}`} role={tone === "bad" ? "alert" : "status"}>
      {title ? <strong>{title}</strong> : null}
      <div>{children}</div>
    </div>
  );
}

export function Hint({children}: {children: ReactNode}) {
  return <p className="hint">{children}</p>;
}

export function CopyButton({
  value,
  label,
  copiedLabel,
  className = "",
}: {
  value: string;
  label: string;
  copiedLabel: string;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  }
  return (
    <button
      type="button"
      className={`btn btn-ghost btn-small ${className}`.trim()}
      onClick={copy}
      aria-label={label}
    >
      <Icon name={copied ? "check" : "copy"} />
      {copied ? copiedLabel : label}
    </button>
  );
}

export function Pagination({
  page,
  hasNext,
  onPrevious,
  onNext,
  labels,
}: {
  page: number;
  hasNext: boolean;
  onPrevious: () => void;
  onNext: () => void;
  labels: {page: string; previous: string; next: string};
}) {
  return (
    <nav className="pagination" aria-label={labels.page}>
      <button
        type="button"
        className="btn btn-ghost btn-small"
        onClick={onPrevious}
        disabled={page <= 1}
      >
        <Icon name="chevronLeft" />
        {labels.previous}
      </button>
      <span className="pagination-label">
        {labels.page} {page}
      </span>
      <button
        type="button"
        className="btn btn-ghost btn-small"
        onClick={onNext}
        disabled={!hasNext}
      >
        {labels.next}
        <Icon name="chevronRight" />
      </button>
    </nav>
  );
}

export type IconName =
  | "overview"
  | "runs"
  | "incidents"
  | "stores"
  | "journeys"
  | "secrets"
  | "channels"
  | "settings"
  | "members"
  | "onboarding"
  | "profile"
  | "sun"
  | "moon"
  | "globe"
  | "plus"
  | "refresh"
  | "arrowRight"
  | "external"
  | "copy"
  | "check"
  | "x"
  | "chevronUp"
  | "chevronDown"
  | "chevronLeft"
  | "chevronRight"
  | "alert"
  | "spark"
  | "clock"
  | "shield";

const paths: Record<IconName, ReactNode> = {
  overview: (
    <>
      <rect x="3" y="3" width="7" height="7" rx="1.5" />
      <rect x="14" y="3" width="7" height="7" rx="1.5" />
      <rect x="3" y="14" width="7" height="7" rx="1.5" />
      <rect x="14" y="14" width="7" height="7" rx="1.5" />
    </>
  ),
  runs: <path d="M7 4.5v15l12-7.5z" />,
  incidents: (
    <>
      <path d="M12 3 2.8 19h18.4L12 3Z" />
      <path d="M12 9v4.5" />
      <path d="M12 16.7h.01" />
    </>
  ),
  stores: (
    <>
      <path d="M4 8h16l-1.2 12H5.2L4 8Z" />
      <path d="M8.5 8V6a3.5 3.5 0 0 1 7 0v2" />
    </>
  ),
  journeys: (
    <>
      <circle cx="6" cy="6" r="2.4" />
      <circle cx="18" cy="18" r="2.4" />
      <path d="M8.4 6H13a4.5 4.5 0 0 1 0 9h-2a4.5 4.5 0 0 0 0 9h4.6" />
    </>
  ),
  secrets: (
    <>
      <circle cx="8" cy="15" r="3.5" />
      <path d="m10.6 12.4 7.2-7.2M15 8l2.5 2.5M17.5 5.5 20 8" />
    </>
  ),
  channels: (
    <>
      <path d="M4 5.5h16v11H8l-4 3.5v-14.5Z" />
      <path d="M8 10h8M8 13h5" />
    </>
  ),
  settings: (
    <>
      <path d="M4 7h16M4 17h16" />
      <circle cx="9" cy="7" r="2.2" />
      <circle cx="15" cy="17" r="2.2" />
    </>
  ),
  members: (
    <>
      <circle cx="9" cy="8" r="3" />
      <path d="M3.5 20a5.5 5.5 0 0 1 11 0" />
      <path d="M16 5.5a3 3 0 0 1 0 5.8M17 14.5a5.5 5.5 0 0 1 3.5 5.5" />
    </>
  ),
  onboarding: (
    <>
      <path d="M4 12.5 9 17 20 6" />
    </>
  ),
  profile: (
    <>
      <circle cx="12" cy="8" r="4" />
      <path d="M4.5 21a7.5 7.5 0 0 1 15 0" />
    </>
  ),
  sun: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
    </>
  ),
  moon: <path d="M20 15.2A8.4 8.4 0 0 1 8.8 4 8.4 8.4 0 1 0 20 15.2Z" />,
  globe: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" />
    </>
  ),
  plus: <path d="M12 5v14M5 12h14" />,
  refresh: (
    <>
      <path d="M20 11a8 8 0 1 0-2.3 5.7" />
      <path d="M20 4v7h-7" />
    </>
  ),
  arrowRight: <path d="M4 12h15M13 6l6 6-6 6" />,
  external: (
    <>
      <path d="M14 4h6v6M20 4l-9 9" />
      <path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />
    </>
  ),
  copy: (
    <>
      <rect x="8" y="8" width="12" height="12" rx="2" />
      <path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" />
    </>
  ),
  check: <path d="m4 12.5 5 5L20 6" />,
  x: <path d="M6 6l12 12M18 6 6 18" />,
  chevronUp: <path d="m6 15 6-6 6 6" />,
  chevronDown: <path d="m6 9 6 6 6-6" />,
  chevronLeft: <path d="m15 6-6 6 6 6" />,
  chevronRight: <path d="m9 6 6 6-6 6" />,
  alert: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7.5V13M12 16.5h.01" />
    </>
  ),
  spark: (
    <>
      <path d="M12 3v4M12 17v4M3 12h4M17 12h4" />
      <path d="m6 6 2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3.5 2" />
    </>
  ),
  shield: (
    <>
      <path d="M12 3 4.5 6v6c0 4.5 3.2 7.7 7.5 9 4.3-1.3 7.5-4.5 7.5-9V6L12 3Z" />
      <path d="m8.5 12 2.3 2.3 4.7-4.6" />
    </>
  ),
};

export function Icon({
  name,
  className = "",
  size = 18,
}: {
  name: IconName;
  className?: string;
  size?: number;
}) {
  return (
    <svg
      className={`icon ${className}`.trim()}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {paths[name]}
    </svg>
  );
}
