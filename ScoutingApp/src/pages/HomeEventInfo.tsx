import { Link } from 'react-router-dom';
import type { EventLiveStreamResponse } from '../api';
import { LiteStreamEmbed } from '../components/LiteStreamEmbed';
import { TeamAvatar } from '../components/TeamAvatar';
import { embeddableUrl } from '../config/embedHosts';
import type { RankingRow } from '../utils/rankings';
import styles from './HomeEventInfo.module.css';
import { buildEventPath } from '../utils/paths';
import { teamDisplayNumber } from '../utils/keys';
import { TeamButton } from '../components/TeamButton';

type HomeEventInfoProps = {
  eventKey: string;
  finished: boolean;
  loading: boolean;
  stream: EventLiveStreamResponse | null;
  rankings: RankingRow[];
  onOpenTeam: (teamKey: string) => void;
  onLeave?: () => void;
};

// One event's rankings and stream: beside the matches on a wide screen, in the Event info
// drawer on a phone.
export function HomeEventInfo({ eventKey, finished, loading, stream, rankings, onOpenTeam, onLeave }: HomeEventInfoProps) {
  const watchUrl = stream
    ? stream.preferred_stream?.watch_url || stream.streams.find((item) => item.watch_url)?.watch_url || stream.game_day_url || null
    : null;
  const embedUrl = embeddableUrl(stream?.preferred_stream?.embed_url);
  return (
    <div className={styles.info}>
      <section className={styles.group}>
        <header className={styles.head}>
          <h4>Rankings</h4>
          {rankings.length > 0 ? <Link className="entity-link" to={buildEventPath(eventKey, 'rankings')} onClick={onLeave}>All rankings</Link> : null}
        </header>
        {loading ? <p className={styles.note}>Loading rankings…</p> : null}
        {!loading && rankings.length === 0 ? <p className={styles.note}>No rankings yet.</p> : null}
        {!loading && rankings.length > 0 ? (
          <div className={styles.rankings}>
            {rankings.map((row) => (
              <TeamButton key={row.team_key} className={styles.rankRow} teamKey={row.team_key} eventKey={eventKey} onOpen={onOpenTeam}>
                <span className={styles.rank}>{row.rank ?? '-'}</span>
                <TeamAvatar teamKey={row.team_key} teamNumber={row.team_number} size={22} />
                <span className={styles.team} title={`${teamDisplayNumber(row)} ${row.nickname}`.trim()}><strong>{teamDisplayNumber(row)}</strong> {row.nickname}</span>
                <span className={styles.record}>{row.record}</span>
              </TeamButton>
            ))}
          </div>
        ) : null}
        {rankings.length > 0 ? (
          <Link className={`entity-link ${styles.build}`} to={`/compare/alliance-advisor?event=${encodeURIComponent(eventKey)}`} onClick={onLeave}>Build an alliance from these teams</Link>
        ) : null}
      </section>

      <section className={styles.group}>
        <header className={styles.head}>
          <h4>{finished ? 'Stream' : 'Live stream'}</h4>
          {watchUrl ? <a className="entity-link" href={watchUrl} target="_blank" rel="noreferrer">Open in a new tab</a> : null}
        </header>
        {loading ? <p className={styles.note}>Loading stream…</p> : null}
        {!loading && !watchUrl && !embedUrl ? <p className={styles.note}>{stream?.detail || 'No webcast for this event.'}</p> : null}
        {!loading && embedUrl ? (
          <div className={styles.embed}><LiteStreamEmbed key={embedUrl} title={`Stream for ${eventKey}`} src={embedUrl} /></div>
        ) : null}
        {!loading && stream?.game_day_url && !finished && stream.game_day_url !== watchUrl ? (
          <a className={`entity-link ${styles.build}`} href={stream.game_day_url} target="_blank" rel="noreferrer">Watch on TBA GameDay</a>
        ) : null}
      </section>
    </div>
  );
}
