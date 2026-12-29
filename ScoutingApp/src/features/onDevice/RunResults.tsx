import { formatDayTime } from '../../utils/formatTime';
import { scoutingMatchLabel } from '../../pages/scoutDraftDisplay';
import { useSyncExternalStore } from 'react';
import { FieldHeatmap } from '../../components/cv/FieldHeatmap';
import type { StoredSession } from './offlineStore';
import { positionHeatmap, rawGridToHeatmap } from './resultHeatmaps';
import { getWorkspaceSession, subscribeWorkspaceSession } from '../workspace/workspaceSession';
import './OnDeviceRun.css';

// The server sends a reason code; a scout needs to know what it means for them.
function shiftPlayMissingText(reason: string): string {
  if (reason === 'shift1_active_alliance_unavailable' || reason === 'missing_shift1_active_alliance') {
    return "Offense and defense need the official results, which aren't posted yet.";
  }
  if (reason === 'analysis_failed') {
    return "Couldn't work out offense and defense.";
  }
  return "No offense or defense for this run.";
}

// 1–5 segmented level bar for offense/defense.
function LevelMeter({
  label,
  level,
  confidence,
  assessable = true,
  variant,
}: {
  label: string;
  level: number;
  confidence?: number;
  assessable?: boolean;
  variant: 'offense' | 'defense';
}) {
  return (
    <div className={`odr-meter odr-meter--${variant}`}>
      <span className="odr-meter__label">
        <span>{label}</span>
        {assessable ? (
          <span className="odr-meter__value">
            {level}/5{confidence != null ? ` · ${Math.round(confidence * 100)}%` : ''}
          </span>
        ) : (
          <span className="odr-meter__na">n/a</span>
        )}
      </span>
      <div className="odr-meter__bar" aria-hidden="true">
        {[1, 2, 3, 4, 5].map((n) => (
          <span key={n} className={`odr-meter__seg${assessable && n <= level ? ' is-on' : ''}`} />
        ))}
      </div>
    </div>
  );
}

function clock(seconds: number): string {
  const value = Math.max(0, Math.floor(seconds));
  return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, '0')}`;
}

export function RunResults({ session, syncing = false }: { session: StoredSession; syncing?: boolean }) {
  const workspaceId = useSyncExternalStore(subscribeWorkspaceSession, () => getWorkspaceSession()?.workspace.id ?? null);
  if (session.workspaceId != null && session.workspaceId !== workspaceId) {
    return <p className="odr-hint">Join the team that recorded this run to see it.</p>;
  }
  const result = session.syncResult;
  const teams = Object.entries(session.payload.pointsByTeam).filter(([, points]) => points.length > 0);
  const pointCount = teams.reduce((sum, [, points]) => sum + points.length, 0);
  return (
    <section className="odr-section" aria-label="Run results">
      <h3 className="odr-results-title" tabIndex={-1}>Run results</h3>
      <p className="odr-hint">{scoutingMatchLabel(session.matchKey || '')} · {formatDayTime(session.createdAt)}</p>
      <p className="odr-summary"><strong>{teams.length}</strong> robot{teams.length === 1 ? '' : 's'} · <strong>{pointCount}</strong> saved positions · <strong>{session.payload.sampledFrameCount}</strong> analyzed frames</p>
      <p className="odr-hint" role="status">
        {syncing ? 'Saved. Syncing…' : session.synced ? 'Synced to your team.' : 'Saved. Waiting to sync.'}
      </p>
      <p className="odr-hint">Offense and defense are estimated from movement. Fuel and cycle times aren't measured.</p>
      {result ? (
        <>
          <p className="odr-hint">Session {result.status} · quality {Math.round(result.quality_score * 100)}%{result.quality.eligible_for_review ? ' · ready for review' : ' · needs a closer look'} (at last sync)</p>
          {result.status === 'provisional' ? <p className="odr-hint">Awaiting review. Doesn't count until accepted.</p> : null}
          {result.status === 'rejected' ? <p className="odr-error">Rejected. Doesn't count toward team scouting.</p> : null}
          {result.reused_run ? <p className="odr-hint">Already on the server.</p> : null}
          {result.skipped_unknown_teams.length > 0 ? <p className="odr-error">Not uploaded: {result.skipped_unknown_teams.join(', ')}. Their positions stay on this device.</p> : null}
        </>
      ) : null}
      {!result?.shift_play || Object.keys(result.shift_play).length === 0 ? (
        <p className="odr-hint">{!session.synced ? 'Offense and defense appear after sync.' : result?.shift_play_missing_reason ? shiftPlayMissingText(result.shift_play_missing_reason) : 'No offense or defense for this run.'}</p>
      ) : null}
      <div className="odr-robots">
        {teams.map(([teamKey, points]) => {
          const shift = result?.shift_play?.[teamKey];
          let start = Infinity;
          let end = -Infinity;
          for (const point of points) {
            if (Number.isFinite(point.timeSec)) { start = Math.min(start, point.timeSec); end = Math.max(end, point.timeSec); }
          }
          return (
            <div key={teamKey} className="odr-robot">
              <div className="odr-robot__head">
                <span className="odr-robot__team">{teamKey.replace(/^frc/i, 'Team ')}</span>
                {shift ? <span className={`odr-badge odr-badge--${shift.alliance}`}>{shift.alliance}</span> : null}
              </div>
              <p className="odr-hint">{points.length} saved positions{Number.isFinite(start) ? ` · observed ${clock(start)}–${clock(end)}, gaps possible` : ''}</p>
              <div>
                <p className="odr-heatmap__title">Observed positions</p>
                <FieldHeatmap data={positionHeatmap(points, teamKey)} />
              </div>
              {shift ? (
                <>
                  <div className="odr-meters">
                    <LevelMeter variant="offense" label="Offense" level={shift.offense.level_1_5} confidence={shift.offense.confidence_0_1} />
                    <LevelMeter variant="defense" label="Defense" level={shift.defense.level_1_5} confidence={shift.defense.confidence_0_1} assessable={shift.defense.assessable} />
                  </div>
                  {shift.heatmaps ? (
                    <div className="odr-heatmaps">
                      <div>
                        <p className="odr-heatmap__title">Attack (own shifts)</p>
                        {shift.heatmaps.attack.some((row) => row.some((value) => value > 0)) ? <FieldHeatmap data={rawGridToHeatmap(shift.heatmaps.attack, teamKey)} /> : <p className="odr-hint">No observed positions during own shifts.</p>}
                      </div>
                      <div>
                        <p className="odr-heatmap__title">Defense (opponent shifts)</p>
                        {shift.heatmaps.defense.some((row) => row.some((value) => value > 0)) ? <FieldHeatmap data={rawGridToHeatmap(shift.heatmaps.defense, teamKey)} /> : <p className="odr-hint">No observed positions during opponent shifts.</p>}
                      </div>
                    </div>
                  ) : null}
                </>
              ) : result?.shift_play ? <p className="odr-hint">Not enough data for offense or defense.</p> : null}
            </div>
          );
        })}
      </div>
      {teams.length === 0 ? <p className="odr-hint">No robot positions were saved in this run.</p> : null}
    </section>
  );
}
