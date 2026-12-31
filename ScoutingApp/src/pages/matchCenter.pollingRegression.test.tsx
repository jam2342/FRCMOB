import { act, cleanup, render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { getEventSchedule, type EventScheduleResponse } from '../api';
import { MatchCenterPage } from './MatchCenterPage';

vi.mock('../components/EventPicker', () => ({ EventPicker: () => null }));
vi.mock('../features/workspace/useWorkspace', () => ({ useWorkspace: () => null }));
vi.mock('../features/prefetch/pageRequests', () => ({ loadMatchCenterPredictions: async () => ({ matches: [] }) }));
vi.mock('../api', () => ({
  getEventSchedule: vi.fn(),
  getEventRatings: async () => ({ ratings: [] }),
  getEventLiveStream: async () => null,
  getEventTeamLiveForm: async () => ({ team_statuses: {} }),
}));

const schedule: EventScheduleResponse = {
  ok: true, event_key: '2026arc', event_name: 'Archimedes', source: 'tba',
  count: 3, published: true, times_published: false,
  matches: [1, 2, 3].map(n => ({
    match_key: '2026arc_qm' + n, display_name: 'QM ' + n, comp_level: 'qm',
    match_number: n, set_number: 1, scheduled_time: null, has_time: false,
    red: [], blue: [], red_score: 20 + n, blue_score: 10, is_completed: true,
  })),
};

function showMatch(match: string) {
  const router = createMemoryRouter([{ path: '/match-center', element: <MatchCenterPage /> }], {
    initialEntries: ['/match-center?event=2026arc&match=' + match],
  });
  render(<RouterProvider router={router} />);
  return router;
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.resetAllMocks();
  localStorage.clear();
});

it('waits for the pending schedule before polling again', async () => {
  vi.useFakeTimers();
  let finish!: (value: EventScheduleResponse) => void;
  vi.mocked(getEventSchedule).mockResolvedValue(schedule).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  showMatch('2026arc_qm1');
  await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
  expect(getEventSchedule).toHaveBeenCalledTimes(1);
  await act(async () => { finish(schedule); });
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
  expect(getEventSchedule).toHaveBeenCalledTimes(2);
});

it('follows a different match and tab in the URL, then restores the first match on Back', async () => {
  vi.mocked(getEventSchedule).mockResolvedValue(schedule);
  const router = showMatch('2026arc_qm1');
  await screen.findByText('Final: 21-10');
  await act(async () => { await router.navigate('/match-center?event=2026arc&match=qm2&tab=teams'); });
  expect(screen.getByText('Final: 22-10')).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'Teams' })).toHaveAttribute('aria-selected', 'true');
  await act(async () => { await router.navigate(-1); });
  expect(screen.getByText('Final: 21-10')).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true');
});

it('recovers a match from a different event by its code before defaulting', async () => {
  vi.mocked(getEventSchedule).mockResolvedValue(schedule);
  const router = showMatch('2026old_qm2');
  await screen.findByText('Final: 22-10');
  expect(new URLSearchParams(router.state.location.search).get('match')).toBe('2026arc_qm2');
});
