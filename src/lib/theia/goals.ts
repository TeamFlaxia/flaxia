// Flaxia Theia local goals: account-scoped longer-term goals for the Goals
// tab. Stored client-side in localStorage for now (no backend yet), SSR-safe
// and failure-safe, with validation/migration for bad stored data.

export type TheiaGoalStatus = 'active' | 'completed';

export interface TheiaGoal {
  id: string;
  title: string;
  status: TheiaGoalStatus;
  createdAt: number;
}

export const THEIA_GOALS_KEY_PREFIX = 'flaxia_theia_goals:';

/** Storage key for one account's goals. */
export function theiaGoalsKey(userId: string): string {
  return `${THEIA_GOALS_KEY_PREFIX}${userId}`;
}

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

function newGoalId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
  } catch {
    // Fall through to the timestamp/random fallback.
  }
  return `goal-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function normalizeGoal(raw: unknown, fallbackCreatedAt: number): TheiaGoal | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const id = typeof record.id === 'string' ? record.id.trim() : '';
  const title = typeof record.title === 'string' ? record.title.trim() : '';
  if (!id || !title) return null;
  const status: TheiaGoalStatus = record.status === 'completed' ? 'completed' : 'active';
  const rawCreated = record.createdAt;
  let createdAt = fallbackCreatedAt;
  if (typeof rawCreated === 'number' && Number.isFinite(rawCreated)) {
    createdAt = rawCreated;
  } else if (typeof rawCreated === 'string') {
    const parsed = Date.parse(rawCreated);
    if (Number.isFinite(parsed)) createdAt = parsed;
  }
  return { id, title, status, createdAt };
}

function normalizeGoals(raw: unknown): TheiaGoal[] {
  let list: unknown[] = [];
  if (Array.isArray(raw)) {
    list = raw;
  } else if (raw && typeof raw === 'object' && Array.isArray((raw as { goals?: unknown }).goals)) {
    list = (raw as { goals: unknown[] }).goals;
  } else {
    return [];
  }
  const now = Date.now();
  const goals: TheiaGoal[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    const goal = normalizeGoal(item, now);
    if (!goal || seen.has(goal.id)) continue;
    seen.add(goal.id);
    goals.push(goal);
  }
  return goals;
}

/** Load one account's goals; bad/absent storage resolves to an empty list. */
export function loadTheiaGoals(userId: string): TheiaGoal[] {
  const store = storage();
  if (!store) return [];
  try {
    const raw = store.getItem(theiaGoalsKey(userId));
    if (!raw) return [];
    return normalizeGoals(JSON.parse(raw));
  } catch {
    return [];
  }
}

/** Persist one account's goals; storage failures are swallowed. */
export function saveTheiaGoals(userId: string, goals: TheiaGoal[]): void {
  const store = storage();
  if (!store) return;
  try {
    store.setItem(theiaGoalsKey(userId), JSON.stringify(normalizeGoals(goals)));
  } catch {
    // Private mode or a storage quota failure: keep the in-memory list.
  }
}

/** Add a trimmed, non-empty goal for an account. */
export function addTheiaGoal(userId: string, title: string): TheiaGoal {
  const trimmed = title.trim();
  if (!trimmed) throw new Error('A goal title is required');
  const goal: TheiaGoal = {
    id: newGoalId(),
    title: trimmed,
    status: 'active',
    createdAt: Date.now(),
  };
  const goals = loadTheiaGoals(userId);
  goals.push(goal);
  saveTheiaGoals(userId, goals);
  return goal;
}

/** Mark an existing goal active or completed. */
export function setTheiaGoalStatus(userId: string, id: string, status: TheiaGoalStatus): void {
  const goals = loadTheiaGoals(userId);
  let changed = false;
  const next = goals.map((goal) => {
    if (goal.id !== id) return goal;
    changed = true;
    return { ...goal, status };
  });
  if (changed) saveTheiaGoals(userId, next);
}

/** Remove an existing goal. */
export function removeTheiaGoal(userId: string, id: string): void {
  const goals = loadTheiaGoals(userId);
  const next = goals.filter((goal) => goal.id !== id);
  if (next.length !== goals.length) saveTheiaGoals(userId, next);
}
