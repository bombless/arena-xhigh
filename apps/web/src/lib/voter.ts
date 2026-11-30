const VOTER_TOKEN_STORAGE_KEY = 'hma_anonymous_voter_token_v1';
const THEME_STORAGE_KEY = 'hma_theme_v1';

function generateRandomId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID().replaceAll('-', '');
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function getOrCreateVoterToken(): string {
  try {
    const existing = window.localStorage.getItem(VOTER_TOKEN_STORAGE_KEY);
    if (existing && existing.length >= 16) {
      return existing;
    }
    const created = `vtr_${generateRandomId()}`;
    window.localStorage.setItem(VOTER_TOKEN_STORAGE_KEY, created);
    return created;
  } catch {
    return `vtr_${generateRandomId()}`;
  }
}

export function createIdempotencyKey(battleId: string): string {
  return `idk_${battleId}_${generateRandomId().slice(0, 12)}`;
}

export type ThemeMode = 'dark' | 'light';

export function getInitialTheme(): ThemeMode {
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === 'light' || saved === 'dark') {
      return saved;
    }
  } catch {
    // ignore storage failures
  }
  return 'dark';
}

export function applyTheme(theme: ThemeMode): void {
  const root = document.documentElement;
  if (theme === 'dark') {
    root.classList.add('dark');
  } else {
    root.classList.remove('dark');
  }
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // ignore storage failures
  }
}
