import { useEffect, useState } from 'react';
import {
  BarChart3,
  BookOpen,
  Database,
  FlaskConical,
  History,
  Moon,
  Sun,
  Swords,
  Trophy,
  WifiOff,
} from 'lucide-react';
import type { DatasetScope } from '@hma/shared';
import { apiClient } from './lib/api';
import { applyTheme, getInitialTheme, getOrCreateVoterToken, type ThemeMode } from './lib/voter';
import { ArenaView } from './components/ArenaView';
import { AdminView } from './components/AdminView';
import { DataView } from './components/DataView';
import { HistoryView } from './components/HistoryView';
import { LeaderboardView } from './components/LeaderboardView';
import { MethodologyView } from './components/MethodologyView';
import { StatisticsView } from './components/StatisticsView';
import { HarmonicLogo, ScopeBadge } from './components/StatusViews';

type NavTab = 'arena' | 'leaderboard' | 'stats' | 'history' | 'methodology' | 'data' | 'admin';

const NAV_ITEMS: Array<{
  id: NavTab;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'arena', label: 'Arena', icon: Swords },
  { id: 'leaderboard', label: 'Leaderboard', icon: Trophy },
  { id: 'stats', label: 'Statistics', icon: BarChart3 },
  { id: 'history', label: 'History', icon: History },
  { id: 'methodology', label: 'Methodology', icon: BookOpen },
  { id: 'data', label: 'Data', icon: Database },
];

function parseTabFromHash(): NavTab {
  const hash = window.location.hash.replace(/^#\/?/, '').toLowerCase();
  if (
    hash === 'arena' ||
    hash === 'leaderboard' ||
    hash === 'stats' ||
    hash === 'history' ||
    hash === 'methodology' ||
    hash === 'data' ||
    hash === 'admin'
  ) {
    return hash;
  }
  return 'arena';
}

export function App() {
  const [activeTab, setActiveTab] = useState<NavTab>(parseTabFromHash);
  const [scope, setScope] = useState<DatasetScope>('real');
  const [demoAllowed, setDemoAllowed] = useState(import.meta.env.VITE_DEMO_ENABLED !== 'false');
  const [theme, setTheme] = useState<ThemeMode>(getInitialTheme);
  const [voterToken] = useState<string>(getOrCreateVoterToken);
  const [isOffline, setIsOffline] = useState<boolean>(!navigator.onLine);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  useEffect(() => {
    const onHashChange = () => setActiveTab(parseTabFromHash());
    const onOnline = () => setIsOffline(false);
    const onOffline = () => setIsOffline(true);

    window.addEventListener('hashchange', onHashChange);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);

    return () => {
      window.removeEventListener('hashchange', onHashChange);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  useEffect(() => {
    let active = true;
    apiClient
      .checkHealth()
      .then((health) => {
        if (!active) return;
        const allow = health.demoAllowed && import.meta.env.VITE_DEMO_ENABLED !== 'false';
        setDemoAllowed(allow);
        if (!allow && scope === 'demo') {
          setScope('real');
        }
      })
      .catch(() => {
        // handled cleanly by individual view banners
      });
    return () => {
      active = false;
    };
  }, [scope]);

  const navigate = (tab: NavTab) => {
    setActiveTab(tab);
    window.location.hash = tab;
  };

  return (
    <div className="lab-grid-bg flex min-h-screen flex-col">
      {/* Top Navigation */}
      <header className="sticky top-0 z-30 border-b border-[var(--border-hairline)] bg-[var(--bg-canvas)]/88 backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <button
            type="button"
            onClick={() => navigate('arena')}
            className="flex items-center gap-3 text-left focus:outline-none"
          >
            <HarmonicLogo className="h-9 w-9 text-[var(--text-primary)]" />
            <div>
              <div className="flex items-center gap-2">
                <span className="text-sm font-bold tracking-tight text-[var(--text-primary)] sm:text-base">
                  Harmonic Mean Arena
                </span>
                <ScopeBadge scope={scope} />
              </div>
              <p className="hidden text-[11px] text-[var(--text-muted)] sm:block">
                HyperFrames Geometric Math Preference Benchmark
              </p>
            </div>
          </button>

          {/* Primary Nav */}
          <nav
            aria-label="Primary navigation"
            className="order-3 flex w-full items-center gap-1 overflow-x-auto pt-1 lg:order-2 lg:w-auto lg:pt-0"
          >
            {NAV_ITEMS.map(({ id, label, icon: Icon }) => {
              const active = activeTab === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => navigate(id)}
                  className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition sm:text-sm ${
                    active
                      ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-sm ring-1 ring-[var(--border-strong)]'
                      : 'text-[var(--text-muted)] hover:bg-[var(--bg-elevated)]/60 hover:text-[var(--text-primary)]'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {label}
                </button>
              );
            })}
          </nav>

          {/* Controls */}
          <div className="order-2 flex items-center gap-2 lg:order-3">
            {demoAllowed && (
              <div
                role="group"
                aria-label="Dataset scope"
                className="inline-flex rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-0.5 text-xs"
              >
                <button
                  type="button"
                  onClick={() => setScope('real')}
                  className={`rounded-md px-2.5 py-1 font-medium transition ${
                    scope === 'real'
                      ? 'bg-[var(--bg-surface)] text-teal-400 shadow-sm'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  Official
                </button>
                <button
                  type="button"
                  onClick={() => setScope('demo')}
                  className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition ${
                    scope === 'demo'
                      ? 'bg-amber-500/20 text-amber-300 shadow-sm'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <FlaskConical className="h-3 w-3" />
                  Demo
                </button>
              </div>
            )}

            <button
              type="button"
              aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
              onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
              className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-2 text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
            >
              {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
          </div>
        </div>
      </header>

      {/* Offline Banner */}
      {isOffline && (
        <div className="border-b border-rose-500/35 bg-rose-500/12 px-4 py-2 text-center text-xs font-medium text-rose-200">
          <span className="inline-flex items-center gap-2">
            <WifiOff className="h-3.5 w-3.5" />
            You appear to be offline. Video streaming and vote submission require an active
            connection.
          </span>
        </div>
      )}

      {/* Explicit Demo Sandbox Warning Banner */}
      {scope === 'demo' && (
        <div className="border-b border-amber-500/35 bg-amber-500/10 px-4 py-2 text-center text-xs text-amber-200">
          <span className="inline-flex flex-wrap items-center justify-center gap-2">
            <FlaskConical className="h-3.5 w-3.5 text-amber-400" />
            <strong>DEMO SANDBOX ACTIVE:</strong> Placeholder MP4 animations and simulated model
            names are strictly isolated from official rankings and official exports.
            <button
              type="button"
              onClick={() => setScope('real')}
              className="underline decoration-amber-400/60 underline-offset-2 hover:text-white"
            >
              Return to Official
            </button>
          </span>
        </div>
      )}

      {/* Main Content */}
      <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 sm:px-6 sm:py-8">
        {activeTab === 'arena' && (
          <ArenaView
            scope={scope}
            voterToken={voterToken}
            onSwitchScope={setScope}
            onVoteRecorded={() => setRefreshKey((k) => k + 1)}
            isOffline={isOffline}
          />
        )}
        {activeTab === 'leaderboard' && <LeaderboardView scope={scope} refreshKey={refreshKey} />}
        {activeTab === 'stats' && <StatisticsView scope={scope} refreshKey={refreshKey} />}
        {activeTab === 'history' && (
          <HistoryView key={scope} scope={scope} refreshKey={refreshKey} />
        )}
        {activeTab === 'methodology' && <MethodologyView scope={scope} />}
        {activeTab === 'data' && <DataView scope={scope} />}
        {activeTab === 'admin' && <AdminView />}
      </main>

      {/* Footer */}
      <footer className="border-t border-[var(--border-hairline)] bg-[var(--bg-surface)]/75">
        <div className="mx-auto flex max-w-7xl flex-col gap-2 px-4 py-5 text-xs text-[var(--text-muted)] sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <p>
            Harmonic Mean Arena · Independent open human-preference experiment (no official
            affiliation with Kaggle or HeyGen).
          </p>
          <p className="flex flex-wrap items-center gap-2">
            <span>
              Rendered with{' '}
              <a
                href="https://github.com/heygen-com/hyperframes"
                target="_blank"
                rel="noreferrer"
                className="underline decoration-dotted underline-offset-2 hover:text-[var(--text-primary)]"
              >
                HyperFrames
              </a>{' '}
              (Apache-2.0) · SQLite + Fastify + React
            </span>
            <span>·</span>
            <button
              type="button"
              onClick={() => navigate('admin')}
              className="underline decoration-dotted underline-offset-2 hover:text-[var(--text-primary)]"
            >
              Operator Console
            </button>
          </p>
        </div>
      </footer>
    </div>
  );
}

export default App;
