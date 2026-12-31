from __future__ import annotations

from collections import defaultdict
from typing import Iterable

from sqlalchemy.orm import Session

from app.db import models


def write_match_lineups(db: Session, event_key: str, links: Iterable[tuple[str, str, str, str]]) -> int:
    # links: (match_key, team_key, alliance, station). A match's lineup replaces its
    # previous one: backup robots and substitutions change lineups mid-event, and merging
    # alone left the replaced robot on the alliance (58 alliances at 5 events had 4-6
    # robots on 2026-10-18). A lineup missing an alliance (unplayed playoffs) only adds.
    by_match: dict[str, list[tuple[str, str, str, str]]] = defaultdict(list)
    seen: set[tuple[str, str]] = set()
    for link in links:
        # One row per robot per match (that's the key). TBA fills a 2-robot alliance with
        # the placeholder frc9999, on both sides at once (2026aroz QF on 2026-10-18); a
        # second insert of the same row failed the whole refresh, so those matches never
        # saved. The first one listed wins.
        if (link[0], link[1]) in seen:
            continue
        seen.add((link[0], link[1]))
        by_match[link[0]].append(link)
    stored: dict[str, list[models.MatchTeam]] = defaultdict(list)
    for row in db.query(models.MatchTeam).filter(models.MatchTeam.match_key.in_(by_match)):
        stored[row.match_key].append(row)
    for match_key, rows in by_match.items():
        if {alliance for _, _, alliance, _ in rows} >= {"red", "blue"}:
            keep = {team_key for _, team_key, _, _ in rows}
            for row in stored[match_key]:
                if row.team_key not in keep:
                    db.delete(row)
        for _, team_key, alliance, station in rows:
            db.merge(
                models.MatchTeam(
                    match_key=match_key,
                    team_key=team_key,
                    event_key=event_key,
                    alliance=alliance,
                    station=station,
                )
            )
    return sum(len(rows) for rows in by_match.values())
