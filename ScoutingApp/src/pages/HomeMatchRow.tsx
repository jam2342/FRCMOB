import type { EventScheduleItem } from '../api';
import { TeamAvatar } from '../components/TeamAvatar';
import { cx } from '../components/ui/primitives/cx';
import { MISSING } from '../utils/formatValue';
import { liveTimerLabel, matchStartTime } from './centerUtils';
import { hasResolvedMatchScores, resolveHomeMatchState } from './homeFeed';
import styles from './HomeMatchRow.module.css';
import { teamDisplayNumber } from '../utils/keys';

function clockTime(seconds: number | null): string {
  if (!seconds) return 'Time TBD';
  return new Date(seconds * 1000).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

type HomeMatchRowProps = {
  match: EventScheduleItem;
  eventKey: string;
  nowMs: number;
  isNext: boolean;
  /** Came in since the last visit. */
  isNew: boolean;
  myTeamKey: string;
  className?: string;
  onOpen: (from: Element | null) => void;
  /** Given where a pointer is precise enough to pick one team; on phones the whole row opens the match. */
  onOpenTeam?: (teamKey: string) => void;
};

// One match on Home, on every screen size: when, who, and the score, in columns that line up
// down the list. The state is said once, under the match name, and a finished match shows only
// its time: "Final" on every row of a finished day told nobody anything.
export function HomeMatchRow({ match, eventKey, nowMs, isNext, isNew, myTeamKey, className, onOpen, onOpenTeam }: HomeMatchRowProps) {
  const state = resolveHomeMatchState(match, nowMs);
  const timer = liveTimerLabel(matchStartTime(match), nowMs);
  const hasScores = hasResolvedMatchScores(match);
  const winner = match.winner_alliance || null;
  const time = clockTime(matchStartTime(match));
  const when = state === 'live' ? `Live ${timer.value}` : isNext ? `In ${timer.value}` : time;
  const teamNames = (side: 'red' | 'blue') => match[side].map(teamDisplayNumber).join(', ') || 'to be decided';
  const label = [
    match.display_name,
    isNew ? 'new since your last visit' : '',
    state === 'live' ? 'live now' : isNext ? 'next up' : state === 'ended' ? 'final' : '',
    time,
    ...(['red', 'blue'] as const).map((side) => `${side} ${teamNames(side)}${hasScores ? `, ${match[`${side}_score`]} points` : ''}`),
    winner === 'red' || winner === 'blue' ? `${winner} won` : winner === 'tie' ? 'tie' : '',
  ].filter(Boolean).join('. ');

  return (
    <article
      data-home-match={match.match_key}
      data-match-state={state}
      className={cx(styles.row, state === 'live' && styles.live, isNext && styles.next, className)}
    >
      <button
        type="button"
        className={styles.open}
        onClick={(event) => onOpen(event.currentTarget.parentElement)}
        aria-label={label}
      />
      <div className={styles.when}>
        <strong>{match.display_name}</strong>
        <span>{when}</span>
      </div>
      {(['red', 'blue'] as const).map((side) => (
        <div key={side} className={cx(styles.alliance, styles[side], winner !== null && winner !== side && winner !== 'tie' && styles.lost)}>
          <span className={styles.teams}>
            {match[side].length === 0 ? 'TBD' : match[side].map((team) => {
              const key = team.team_key.toLowerCase();
              const mine = key === myTeamKey;
              const number = teamDisplayNumber(team);
              return onOpenTeam ? (
                <button
                  key={key}
                  type="button"
                  className={cx(styles.team, mine && styles.mine)}
                  data-team-peek={key}
                  data-team-peek-event={eventKey}
                  onClick={() => onOpenTeam(key)}
                  aria-label={`Open team ${number}${mine ? ', your team' : ''}`}
                >
                  <TeamAvatar teamKey={key} teamNumber={team.team_number} eventKey={eventKey} size={16} />
                  {number}
                </button>
              ) : (
                <span key={key} className={cx(styles.team, mine && styles.mine)}>{number}</span>
              );
            })}
          </span>
          <span className={styles.score}>{hasScores ? match[`${side}_score`] : state === 'ended' ? MISSING : ''}</span>
        </div>
      ))}
    </article>
  );
}
