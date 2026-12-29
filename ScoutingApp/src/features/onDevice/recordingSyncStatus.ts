import type { StoredSession } from './offlineStore';

export type RecordingSyncFailure = {
  kind: 'connection' | 'server' | 'access' | 'rejected';
  status?: number;
  at: number;
};

// Store a bounded category, never raw server messages or authorization data.
export function classifyRecordingSyncFailure(error: unknown): RecordingSyncFailure {
  const status = error && typeof error === 'object' && 'status' in error && typeof error.status === 'number'
    ? error.status : undefined;
  const kind = status === 401 || status === 403 ? 'access'
    : status === 408 || status === 429 || (status !== undefined && status >= 500) ? 'server'
      : status !== undefined && status >= 400 && status < 500 ? 'rejected' : 'connection';
  return { kind, status, at: Date.now() };
}

export type RecordingSyncState = 'join-team' | 'other-team' | 'rejected' | 'access' | 'offline' | 'server' | 'connection' | 'waiting';

export function recordingSyncState(session: StoredSession, workspaceId: number | null, online: boolean): RecordingSyncState {
  if (workspaceId === null) return session.syncFailure?.kind === 'access' ? 'access' : 'join-team';
  if (session.workspaceId != null && session.workspaceId !== workspaceId) return 'other-team';
  if (session.syncFailure?.kind === 'rejected' || session.syncFailure?.kind === 'access') return session.syncFailure.kind;
  if (!online) return 'offline';
  return session.syncFailure?.kind ?? 'waiting';
}

export const RECORDING_SYNC_LABELS: Record<RecordingSyncState, string> = {
  'join-team': 'Join your team to upload this recording.',
  'other-team': 'Saved for another team. Switch back to upload it.',
  rejected: 'The server refused this recording. It\'s still saved here: retry, or export a copy.',
  access: 'Rejoin this recording\'s team, then retry.',
  offline: 'Saved offline. It will upload when you reconnect.',
  server: 'Server busy. Saved here; retrying on its own.',
  connection: 'Connection lost. Saved here; retrying on its own.',
  waiting: 'Saved here, waiting to upload.',
};

export function recordingRecovery(session: StoredSession) {
  const { id, eventKey, matchKey, createdAt, workspaceId, workspaceName, payload, syncFailure } = session;
  return { id, eventKey, matchKey, createdAt, workspaceId, workspaceName, payload, syncFailure };
}
