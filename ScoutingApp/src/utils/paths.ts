import { eventKeyFromMatchKey, normalizeKey, normalizeMatchKey } from './keys';

// Every in-app link to a team, event or match is built here.
function withQuery(path: string, params: Record<string, string | null | undefined>): string {
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(params)) if (value) query.set(name, value);
  // Not query.size: Safari has it only from 17.
  const text = query.toString();
  return text ? `${path}?${text}` : path;
}

export function buildTeamCenterPath(teamKey: string | null | undefined, eventKey?: string | null, tab?: string): string {
  return withQuery('/team-center', { team: normalizeKey(teamKey), event: normalizeKey(eventKey), tab });
}

export function buildEventPath(eventKey: string | null | undefined, tab?: string): string {
  return withQuery('/events', { event: normalizeKey(eventKey), tab });
}

export function buildEventSearchPath(query: string, region?: string): string {
  return withQuery('/events', { q: query, region: region === 'all' ? '' : region });
}

export function buildMatchCenterPath(
  rawEventKey: string | null | undefined,
  rawMatchKey: string | null | undefined,
): string {
  const providedEventKey = normalizeKey(rawEventKey);
  // If the match key already encodes an event, trust it to avoid
  // event/match mismatches that can reset selection to the first row.
  const eventKey = eventKeyFromMatchKey(normalizeMatchKey(rawMatchKey, providedEventKey)) || providedEventKey;
  return withQuery('/match-center', { event: eventKey, match: normalizeMatchKey(rawMatchKey, eventKey) });
}
