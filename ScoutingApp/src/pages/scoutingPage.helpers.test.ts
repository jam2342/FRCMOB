import { describe, expect, it } from 'vitest';
import {
  EMPTY_FORM,
  applyAutoScoutDraftPayload,
  buildSavedScoutingEntry,
  normalizeEntry,
  pointsFromForm,
} from './scoutingPage.helpers';

describe('scoutingPage helpers', () => {
  it('merges auto-scout draft patches into the live form without clobbering unrelated fields', () => {
    const baseForm = {
      ...EMPTY_FORM,
      teleop_scored: 7,
      offense_level_1_5: 2 as const,
    };

    const next = applyAutoScoutDraftPayload(baseForm, {
      form_patch: {
        auto_mobility: true,
        auto_scored: 3,
        endgame_mode: 'parked',
      },
      notes_seed: 'Auto seed',
      derived_insights: {},
    });

    expect(next.auto_mobility).toBe(true);
    expect(next.auto_scored).toBe(3);
    expect(next.endgame_mode).toBe('parked');
    expect(next.teleop_scored).toBe(7);
    expect(next.offense_level_1_5).toBe(2);
  });

  it('preserves reviewed-auto metadata and field overrides through normalizeEntry', () => {
    const form = applyAutoScoutDraftPayload(EMPTY_FORM, {
      form_patch: {
        auto_mobility: true,
        auto_scored: 2,
        teleop_scored: 9,
      },
      notes_seed: 'Robot crossed the mobility line cleanly.',
      derived_insights: {
        cycle_pace_summary: {
          est_cycles: 8,
          cycle_time_sec: 12.5,
        },
      },
    });
    const points = pointsFromForm(form);

    const entry = buildSavedScoutingEntry({
      saved_at_ms: 1_710_000_000_000,
      scout_profile: 'Jamal',
      room_key: 'room-alpha',
      mode: 'match',
      event_key: '2026txhou',
      match_key: '2026txhou_qm1',
      match_display: 'Qualification 1',
      team_key: 'frc118',
      team_label: '#118 · Robonauts',
      alliance: 'red',
      station: 'r1',
      points,
      form,
      notes: 'Robot crossed the mobility line cleanly.\nHuman note.',
      entry_source: 'reviewed_auto',
      auto_scout_meta: {
        draft_id: 42,
        mapper_version: '2026_v1',
        analysis_version: 'video_v3_tracks',
        approved_at_ms: 1_710_000_005_000,
      },
      field_overrides: {
        auto_mobility: {
          from: true,
          to: false,
        },
      },
    });

    const normalized = normalizeEntry(entry);

    expect(normalized).not.toBeNull();
    expect(normalized?.entry_source).toBe('reviewed_auto');
    expect(normalized?.auto_scout_meta).toEqual({
      draft_id: 42,
      mapper_version: '2026_v1',
      analysis_version: 'video_v3_tracks',
      approved_at_ms: 1_710_000_005_000,
    });
    expect(normalized?.field_overrides).toEqual({
      auto_mobility: {
        from: true,
        to: false,
      },
    });
  });

  it('drops auto-scout metadata when saving a manual entry', () => {
    const form = {
      ...EMPTY_FORM,
      teleop_scored: 5,
    };
    const points = pointsFromForm(form);

    const entry = buildSavedScoutingEntry({
      saved_at_ms: 1_710_000_010_000,
      scout_profile: 'Jamal',
      room_key: null,
      mode: 'match',
      event_key: '2026txhou',
      match_key: '2026txhou_qm2',
      match_display: 'Qualification 2',
      team_key: 'frc148',
      team_label: '#148 · Robowranglers',
      alliance: 'blue',
      station: 'b2',
      points,
      form,
      notes: 'Manual scout only.',
      entry_source: 'manual',
      auto_scout_meta: {
        draft_id: 99,
        mapper_version: '2026_v1',
        analysis_version: 'video_v3_tracks',
        approved_at_ms: 1_710_000_010_500,
      },
      field_overrides: {
        auto_mobility: {
          from: true,
          to: false,
        },
      },
    });

    expect(entry.entry_source).toBe('manual');
    expect(entry.auto_scout_meta).toBeNull();
    expect(entry.field_overrides).toBeNull();
  });
});

describe('reports a room snapshot or another tab must not erase', () => {
  it('keeps a correction still on its way when the snapshot has the older version', async () => {
    const { replaceRoomEntries, normalizeEntry } = await import('./scoutingPage.helpers');
    const base = normalizeEntry({ id: 'e1', event_key: '2026arc', match_key: '2026arc_qm1', team_key: 'frc971', scout_profile: 'Sam' })!;
    const older = { ...base, saved_at_ms: 1000, room_key: 'room-a', server_synced: true, notes: 'v1' };
    const correction = { ...base, saved_at_ms: 2000, room_key: 'room-a', server_synced: false, notes: 'v2' };
    const [kept] = replaceRoomEntries([correction], 'room-a', [older]);
    expect(kept.notes).toBe('v2');
    expect(kept.server_synced).toBe(false);
    // Once the server has the correction, its copy wins as before.
    const [settled] = replaceRoomEntries([correction], 'room-a', [{ ...correction, server_synced: true }]);
    expect(settled.server_synced).toBe(true);
  });

  it("adds reports only another tab saved, newest first, without changing this tab's", async () => {
    const { withReportsFromOtherTabs, normalizeEntry } = await import('./scoutingPage.helpers');
    const make = (id: string, at: number, notes = '') =>
      ({ ...normalizeEntry({ id, event_key: '2026arc', match_key: `2026arc_qm${id}`, team_key: 'frc254', scout_profile: 'Sam' })!, saved_at_ms: at, notes });
    const mine = [make('1', 3000, 'mine')];
    const stored = [make('2', 2000), make('1', 1000, 'stale')];
    const merged = withReportsFromOtherTabs(mine, stored);
    expect(merged.map((row) => row.id)).toEqual(['1', '2']);
    expect(merged[0].notes).toBe('mine');
    expect(withReportsFromOtherTabs(mine, [])).toBe(mine);
  });
});

describe('quick tags on a report', () => {
  it('survive storage and reload, known tags only', () => {
    const entry = normalizeEntry({ id: 'e1', event_key: '2026arc', match_key: '2026arc_qm1', team_key: 'frc254', scout_profile: 'Sam', notes: 'pinned', tags: ['tipped', 'defense', 'bogus'] })!;
    expect(entry.tags).toEqual(['defense', 'tipped']);
    const reloaded = normalizeEntry(JSON.parse(JSON.stringify(entry)))!;
    expect(reloaded.tags).toEqual(['defense', 'tipped']);
  });

  it('are empty on reports saved before tags existed', () => {
    expect(normalizeEntry({ id: 'e2', team_key: 'frc1', notes: 'old' })!.tags).toEqual([]);
  });
});
