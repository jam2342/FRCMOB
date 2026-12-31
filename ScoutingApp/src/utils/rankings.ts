import { asRecord, parseNumber } from '../pages/centerUtils';
import { MISSING } from './formatValue';
import { compareTeamKeys, normalizeKey, teamNumberFromTeamKey } from './keys';

export type RankingRow = {
  team_key: string;
  team_number: number;
  // Empty until a name is known; TBA's own rows carry none.
  nickname: string;
  rank: number | null;
  matches_played: number | null;
  record: string;
  sort_orders: number[];
};

// The official rankings are TBA's object with the rows one level down.
export function rankingRowsOf(rankings: unknown): Record<string, unknown>[] {
  const rows = asRecord(rankings)?.rankings;
  return Array.isArray(rows) ? rows.map(asRecord).filter((row): row is Record<string, unknown> => row !== null) : [];
}

function recordText(value: unknown): string {
  const record = asRecord(value);
  if (!record || (record.wins === undefined && record.losses === undefined && record.ties === undefined)) return MISSING;
  return [record.wins, record.losses, record.ties].map((count) => parseNumber(count) ?? 0).join('-');
}

export function byRank(a: { team_key: string; rank: number | null }, b: { team_key: string; rank: number | null }): number {
  if (a.rank !== b.rank) return (a.rank ?? Infinity) - (b.rank ?? Infinity);
  return compareTeamKeys(a.team_key, b.team_key);
}

// Best first; teams with no rank last.
export function parseRankingRows(
  rankings: unknown,
  teams: Record<string, { number: number; nickname: string | null }> = {},
): RankingRow[] {
  return rankingRowsOf(rankings)
    .filter((row) => normalizeKey(row.team_key))
    .map((row) => {
      const teamKey = normalizeKey(row.team_key);
      const named = typeof row.nickname === 'string' && normalizeKey(row.nickname) !== teamKey ? row.nickname : '';
      return {
        team_key: teamKey,
        team_number: teams[teamKey]?.number ?? parseNumber(row.team_number) ?? teamNumberFromTeamKey(teamKey) ?? 0,
        nickname: teams[teamKey]?.nickname || named,
        rank: parseNumber(row.rank),
        matches_played: parseNumber(row.matches_played),
        record: recordText(row.record),
        sort_orders: (Array.isArray(row.sort_orders) ? row.sort_orders : [])
          .map(parseNumber)
          .filter((value): value is number => value !== null),
      };
    })
    .sort(byRank);
}
