import { useCallback, useEffect, useState } from 'react';
import { getEventRatings, type EventTeamRatingItem } from '../api';
import { normalizeKey } from '../utils/keys';

// Each team's FRCMOB rating at one event (the cached summary other pages read), asked for once
// `enabled`. Null until it arrives or if it can't: pages show everything else without it.
export function useEventRatings(eventKey: string, enabled: boolean): (teamKey: string) => EventTeamRatingItem | null {
  const [loaded, setLoaded] = useState<{ eventKey: string; byTeam: Record<string, EventTeamRatingItem> } | null>(null);
  const loadedKey = loaded?.eventKey;
  useEffect(() => {
    if (!eventKey || !enabled || loadedKey === eventKey) return;
    let live = true;
    getEventRatings(eventKey)
      .then((response) => {
        if (!live) return;
        setLoaded({ eventKey, byTeam: Object.fromEntries((response.ratings || []).map((row) => [normalizeKey(row.team_key), row])) });
      })
      .catch(() => undefined);
    return () => { live = false; };
  }, [eventKey, enabled, loadedKey]);
  return useCallback(
    (teamKey) => (loaded?.eventKey === eventKey ? loaded.byTeam[normalizeKey(teamKey)] || null : null),
    [eventKey, loaded],
  );
}
