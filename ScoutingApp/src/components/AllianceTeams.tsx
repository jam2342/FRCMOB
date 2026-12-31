import type { EventScheduleItem, EventTeamLiveFormEntry } from '../api';
import { normalizeKey, teamDisplayNumber, teamLabel } from '../utils/keys';
import { matchHasScores, matchWinner } from '../utils/matchStatus';
import { TeamFormStrip } from './TeamFormStrip';

type AllianceTeamsProps = {
  match: EventScheduleItem;
  eventKey: string;
  liveStatus: Record<string, EventTeamLiveFormEntry>;
  onOpenTeam: (teamKey: string) => void;
  // Two boxes side by side, or Match Center's flat list on a phone.
  look?: 'columns' | 'list';
  className?: string;
};

// Both alliances of a match: score, robots, recent form, and a tap to the team's page.
export function AllianceTeams({ match, eventKey, liveStatus, onOpenTeam, look = 'columns', className = '' }: AllianceTeamsProps) {
  const winner = matchWinner(match);
  const list = look === 'list';
  const sides = (['red', 'blue'] as const).map((side) => {
    const name = side === 'red' ? 'Red Alliance' : 'Blue Alliance';
    const score = matchHasScores(match) ? match[`${side}_score`] : null;
    const teams = match[side].map((team) => {
      const teamKey = normalizeKey(team.team_key);
      const entry = liveStatus[teamKey] || null;
      return (
        <button
          key={team.team_key}
          type="button"
          className={list ? 'fm-team-row' : 'center-team-chip'}
          data-team-peek={teamKey}
          data-team-peek-event={eventKey}
          onClick={() => onOpenTeam(team.team_key)}
          title={`View Team ${teamDisplayNumber(team)}`}
        >
          <span className={list ? 'fm-team-name' : undefined}>{teamLabel(team)}</span>
          <span className={list ? 'fm-team-form' : 'center-chip-inline'}>
            {entry?.is_live ? <i className="center-live-dot" aria-hidden="true" /> : null}
            <TeamFormStrip entry={entry} />
          </span>
        </button>
      );
    });
    if (list) {
      return (
        <div key={side} className="fm-alliance-section">
          <span className={`fm-alliance-section-label ${side}`}>
            {name}
            {score !== null ? <span className="fm-section-score">· {score}</span> : null}
          </span>
          {teams}
        </div>
      );
    }
    return (
      <div key={side} className={`center-alliance-col ${side} ${winner === side ? 'winner' : ''}`.trim()}>
        <label>{name}{score !== null ? ` · ${score}` : ''}</label>
        {teams}
      </div>
    );
  });
  return list ? <>{sides}</> : <div className={`center-alliance-split ${className}`.trim()}>{sides}</div>;
}
