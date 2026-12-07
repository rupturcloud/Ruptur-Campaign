export interface SortableSession {
  name: string;
  displayName?: string | null;
  status: string;
}

export interface SessionSnapshotComparable {
  status?: string | null;
  meId?: string | null;
  meJid?: string | null;
  meLid?: string | null;
  mePushName?: string | null;
  profilePicUrl?: string | null;
  qr?: string | null;
}

export interface StaleSessionCandidate {
  id: string;
  name: string;
  displayName?: string | null;
  provider: string;
  uazapiHost?: string | null;
  uazapiInstanceId?: string | null;
}

const STATUS_SORT_RANK: Record<string, number> = {
  WORKING: 0,
  SCAN_QR_CODE: 1,
  STOPPED: 2,
  FAILED: 3,
};

function normalizeHost(host?: string | null): string {
  return String(host || '').trim().replace(/\/+$/, '').toLowerCase();
}

export function sortSessionsStable<T extends SortableSession>(sessions: T[]): T[] {
  return [...sessions].sort((a, b) => {
    const rankA = STATUS_SORT_RANK[a.status] ?? 99;
    const rankB = STATUS_SORT_RANK[b.status] ?? 99;
    if (rankA !== rankB) return rankA - rankB;
    const labelA = String(a.displayName || a.name || '').toLowerCase();
    const labelB = String(b.displayName || b.name || '').toLowerCase();
    const labelCmp = labelA.localeCompare(labelB);
    if (labelCmp !== 0) return labelCmp;
    return String(a.name || '').localeCompare(String(b.name || ''));
  });
}

export function hasSessionSnapshotChanged(
  existing: SessionSnapshotComparable,
  next: SessionSnapshotComparable
): boolean {
  const keys: (keyof SessionSnapshotComparable)[] = [
    'status',
    'meId',
    'meJid',
    'meLid',
    'mePushName',
    'profilePicUrl',
    'qr',
  ];
  return keys.some((key) => (existing[key] ?? null) !== (next[key] ?? null));
}

export function findStaleUazapiSessionIds(
  dbRows: StaleSessionCandidate[],
  opts: {
    host: string;
    remoteIdentities: Set<string>;
    remoteNames: Set<string>;
    allowedNames?: Set<string> | null;
  }
): string[] {
  const targetHost = normalizeHost(opts.host);
  const staleIds: string[] = [];

  for (const row of dbRows) {
    if (row.provider !== 'UAZAPI') continue;
    const rowHost = normalizeHost(row.uazapiHost);
    if (rowHost && targetHost && rowHost !== targetHost) continue;

    const cleanName = String(row.name || '').replace(/_[0-9a-f]{8}$/, '');
    const inRemoteById = Boolean(row.uazapiInstanceId && opts.remoteIdentities.has(row.uazapiInstanceId));
    const inRemoteByName =
      opts.remoteNames.has(row.name) ||
      (row.displayName ? opts.remoteNames.has(row.displayName) : false) ||
      opts.remoteNames.has(cleanName);

    const allowedByKernel =
      !opts.allowedNames ||
      opts.allowedNames.has(row.name) ||
      (row.displayName ? opts.allowedNames.has(row.displayName) : false) ||
      opts.allowedNames.has(cleanName);

    if ((!inRemoteById && !inRemoteByName) || !allowedByKernel) {
      staleIds.push(row.id);
    }
  }

  return staleIds;
}

export function shouldRunThrottledAction(
  cache: Map<string, number>,
  key: string,
  ttlMs: number,
  force = false,
  now = Date.now()
): boolean {
  const lastRun = cache.get(key);
  if (!force && lastRun !== undefined && now - lastRun < ttlMs) {
    return false;
  }
  cache.set(key, now);
  return true;
}
