import type { ReactNode } from 'react';
import { AlertTriangle, FlaskConical, RefreshCw, WifiOff } from 'lucide-react';
import type { DatasetScope } from '@hma/shared';

export function HarmonicLogo({ className = 'w-7 h-7' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 36 36"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <rect
        x="1.5"
        y="1.5"
        width="33"
        height="33"
        rx="8"
        stroke="currentColor"
        strokeOpacity="0.22"
        strokeWidth="1.5"
      />
      {/* Trapezoid sides representing a and b with diagonal intersection chord = H(a,b) */}
      <path d="M8 27V10" stroke="var(--accent-a)" strokeWidth="2.2" strokeLinecap="round" />
      <path d="M28 27V15" stroke="var(--accent-b)" strokeWidth="2.2" strokeLinecap="round" />
      <path
        d="M8 10L28 27M8 27L28 15"
        stroke="currentColor"
        strokeOpacity="0.38"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
      <path d="M16.1 27V16.9" stroke="var(--accent-a)" strokeWidth="2.2" strokeLinecap="round" />
      <circle cx="16.1" cy="16.9" r="2.2" fill="var(--accent-b)" />
    </svg>
  );
}

export function ScopeBadge({ scope }: { scope: DatasetScope }) {
  if (scope === 'demo') {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/40 bg-amber-500/12 px-2.5 py-0.5 text-xs font-medium text-amber-400">
        <FlaskConical className="h-3.5 w-3.5" />
        DEMO SANDBOX
      </span>
    );
  }

  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-teal-500/35 bg-teal-500/10 px-2.5 py-0.5 text-xs font-medium text-teal-400">
      <span className="h-1.5 w-1.5 rounded-full bg-teal-400" />
      OFFICIAL
    </span>
  );
}

export function LoadingPanel({ label = 'Loading benchmark data...' }: { label?: string }) {
  return (
    <div className="surface-card rounded-2xl p-6 sm:p-8">
      <div className="mb-5 flex items-center justify-between">
        <div className="h-5 w-44 animate-pulse rounded-md bg-slate-500/15" />
        <div className="h-5 w-24 animate-pulse rounded-full bg-slate-500/15" />
      </div>
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <div className="aspect-video w-full animate-pulse rounded-xl bg-slate-500/12" />
        <div className="aspect-video w-full animate-pulse rounded-xl bg-slate-500/12" />
      </div>
      <p className="mt-5 text-center text-sm text-[var(--text-muted)]">{label}</p>
    </div>
  );
}

export function ErrorBanner({
  title = 'Unable to reach benchmark API',
  message,
  isOffline = false,
  onRetry,
}: {
  title?: string;
  message: string;
  isOffline?: boolean;
  onRetry?: () => void;
}) {
  return (
    <div
      role="alert"
      className="surface-card rounded-2xl border-rose-500/35 bg-rose-500/8 p-5 sm:p-6"
    >
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-3">
          <div className="rounded-lg bg-rose-500/15 p-2 text-rose-400">
            {isOffline ? <WifiOff className="h-5 w-5" /> : <AlertTriangle className="h-5 w-5" />}
          </div>
          <div>
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">{title}</h3>
            <p className="mt-1 text-sm text-[var(--text-secondary)]">{message}</p>
          </div>
        </div>
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex shrink-0 items-center justify-center gap-2 rounded-lg border border-rose-500/35 bg-rose-500/15 px-3.5 py-2 text-xs font-medium text-rose-200 transition hover:bg-rose-500/25 focus:outline-none focus:ring-2 focus:ring-rose-400/50"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Retry
          </button>
        )}
      </div>
    </div>
  );
}

export function EmptyStateCard({
  icon,
  title,
  description,
  action,
}: {
  icon: ReactNode;
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="surface-card flex flex-col items-center justify-center rounded-2xl px-6 py-12 text-center sm:px-10 sm:py-16">
      <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--text-muted)]">
        {icon}
      </div>
      <h3 className="text-lg font-semibold tracking-tight text-[var(--text-primary)]">{title}</h3>
      <p className="mt-2 max-w-lg text-sm leading-relaxed text-[var(--text-secondary)]">
        {description}
      </p>
      {action && <div className="mt-6 flex flex-wrap justify-center gap-3">{action}</div>}
    </div>
  );
}
