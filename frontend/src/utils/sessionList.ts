export interface SessionListItem {
  name: string;
  displayName?: string;
  status: string;
  provider: string;
  me?: {
    id?: string;
    pushName?: string;
    lid?: string;
    jid?: string;
    profilePicUrl?: string | null;
  } | null;
  meId?: string | null;
  meJid?: string | null;
  mePushName?: string | null;
  profilePicUrl?: string | null;
  qr?: string | null;
}

export type SessionFilterTab = 'ALL' | 'CONNECTED' | 'DISCONNECTED';

const STATUS_RANK: Record<string, number> = {
  WORKING: 0,
  SCAN_QR_CODE: 1,
  STOPPED: 2,
  FAILED: 3,
};

export function sortAndNormalizeSessions<T extends SessionListItem>(sessions: T[]): T[] {
  return [...sessions].sort((a, b) => {
    const rankA = STATUS_RANK[a.status] ?? 99;
    const rankB = STATUS_RANK[b.status] ?? 99;
    if (rankA !== rankB) return rankA - rankB;
    const labelA = String(a.displayName || a.name || '').toLowerCase();
    const labelB = String(b.displayName || b.name || '').toLowerCase();
    const cmp = labelA.localeCompare(labelB);
    if (cmp !== 0) return cmp;
    return String(a.name || '').localeCompare(String(b.name || ''));
  });
}

export function sessionsFingerprint(sessions: SessionListItem[]): string {
  return sortAndNormalizeSessions(sessions)
    .map((s) =>
      [
        s.name,
        s.displayName || '',
        s.status || '',
        s.provider || '',
        s.me?.id || s.meId || '',
        s.me?.pushName || s.mePushName || '',
        s.me?.jid || s.meJid || '',
        s.me?.profilePicUrl || s.profilePicUrl || '',
        s.qr ? s.qr.slice(0, 32) : '',
      ].join('|')
    )
    .join('\n');
}

export function summarizeSessions(sessions: SessionListItem[]) {
  const connected = sessions.filter((s) => s.status === 'WORKING').length;
  return {
    total: sessions.length,
    connected,
    attention: sessions.length - connected,
  };
}

export function filterSessionsByTab<T extends SessionListItem>(
  sessions: T[],
  tab: SessionFilterTab
): T[] {
  if (tab === 'CONNECTED') return sessions.filter((s) => s.status === 'WORKING');
  if (tab === 'DISCONNECTED') return sessions.filter((s) => s.status !== 'WORKING');
  return sessions;
}
