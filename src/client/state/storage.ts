// Persistent client storage (client ID, daily progress cache, streaks, personal bests, mute)
import type {
  CompletedRunSummary,
  RoundIndex,
  RoundRevealPayload,
} from '../../shared/protocol';

const CLIENT_ID_KEY = 'calibrate:clientId';
const MUTED_KEY = 'calibrate:muted';
const HISTORY_KEY = 'calibrate:history';
const DAILY_PREFIX = 'calibrate:daily:';

export interface StoredDailyState {
  dateUTC: string;
  dayNumber: number;
  rounds: Partial<Record<RoundIndex, RoundRevealPayload>>;
  completedRun: CompletedRunSummary | null;
}

export interface HistoryEntry {
  dateUTC: string;
  dayNumber: number;
  totalScore: number;
  scores: [number, number, number, number, number];
}

export interface CareerStats {
  currentStreak: number;
  bestStreak: number;
  personalBest: number;
  completedDays: number;
  entries: HistoryEntry[];
}

function safeGet(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeSet(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Ignore storage quota or private browsing errors
  }
}

function generateClientId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function getOrCreateClientId(): string {
  const existing = safeGet(CLIENT_ID_KEY);
  if (existing && existing.length >= 8) {
    return existing;
  }
  const created = generateClientId();
  safeSet(CLIENT_ID_KEY, created);
  return created;
}

export function saveClientId(id: string): void {
  if (id && id.length >= 8) {
    safeSet(CLIENT_ID_KEY, id);
  }
}

export function getStoredMuted(): boolean {
  return safeGet(MUTED_KEY) === '1' || safeGet(MUTED_KEY) === 'true';
}

export function setStoredMuted(muted: boolean): void {
  safeSet(MUTED_KEY, muted ? '1' : '0');
}

export function loadDailyCache(dateUTC: string): StoredDailyState | null {
  const raw = safeGet(`${DAILY_PREFIX}${dateUTC}`);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as StoredDailyState;
    if (parsed && parsed.dateUTC === dateUTC && typeof parsed.rounds === 'object') {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

export function saveDailyCache(state: StoredDailyState): void {
  safeSet(`${DAILY_PREFIX}${state.dateUTC}`, JSON.stringify(state));
}

function parseUtcDayMs(dateUTC: string): number {
  const parts = dateUTC.split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) {
    return NaN;
  }
  return Date.UTC(parts[0], parts[1] - 1, parts[2]);
}

function dayDiff(aDateUTC: string, bDateUTC: string): number {
  const a = parseUtcDayMs(aDateUTC);
  const b = parseUtcDayMs(bDateUTC);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 999;
  return Math.round((b - a) / 86_400_000);
}

export function loadHistory(): HistoryEntry[] {
  const raw = safeGet(HISTORY_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is HistoryEntry =>
        item &&
        typeof item.dateUTC === 'string' &&
        typeof item.totalScore === 'number' &&
        Array.isArray(item.scores) &&
        item.scores.length === 5
    );
  } catch {
    return [];
  }
}

export function recordCompletedDaily(entry: HistoryEntry): CareerStats {
  const history = loadHistory();
  const idx = history.findIndex((h) => h.dateUTC === entry.dateUTC);
  if (idx >= 0) {
    history[idx] = entry;
  } else {
    history.push(entry);
  }
  history.sort((a, b) => a.dateUTC.localeCompare(b.dateUTC));
  safeSet(HISTORY_KEY, JSON.stringify(history));
  return computeCareerStats(entry.dateUTC, history);
}

export function computeCareerStats(
  todayUTC: string,
  existing?: HistoryEntry[]
): CareerStats {
  const entries = (existing ?? loadHistory())
    .slice()
    .sort((a, b) => a.dateUTC.localeCompare(b.dateUTC));

  if (entries.length === 0) {
    return {
      currentStreak: 0,
      bestStreak: 0,
      personalBest: 0,
      completedDays: 0,
      entries: [],
    };
  }

  let personalBest = 0;
  let bestStreak = 1;
  let runStreak = 1;

  for (let i = 0; i < entries.length; i++) {
    if (entries[i].totalScore > personalBest) {
      personalBest = entries[i].totalScore;
    }
    if (i > 0) {
      const diff = dayDiff(entries[i - 1].dateUTC, entries[i].dateUTC);
      if (diff === 1) {
        runStreak += 1;
      } else if (diff > 1) {
        runStreak = 1;
      }
      if (runStreak > bestStreak) {
        bestStreak = runStreak;
      }
    }
  }

  const latest = entries[entries.length - 1];
  const gapToToday = dayDiff(latest.dateUTC, todayUTC);
  let currentStreak = 0;
  if (gapToToday === 0 || gapToToday === 1) {
    currentStreak = 1;
    for (let i = entries.length - 2; i >= 0; i--) {
      if (dayDiff(entries[i].dateUTC, entries[i + 1].dateUTC) === 1) {
        currentStreak += 1;
      } else {
        break;
      }
    }
  }

  return {
    currentStreak,
    bestStreak,
    personalBest,
    completedDays: entries.length,
    entries,
  };
}
