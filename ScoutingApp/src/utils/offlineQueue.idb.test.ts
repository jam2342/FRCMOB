import { idbDone, idbRequest, openIdb } from './idb';
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal('indexedDB', new IDBFactory());
  window.localStorage.clear();
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const change = { method: 'POST', url: '/api/pit-scouting', body: '{"notes":"match notes"}', headers: {}, label: 'Pit notes' };

describe('durable scouting queue', () => {
  it('recovers committed writes after reopening the application', async () => {
    const queue = await import('./offlineQueue');
    await queue.enqueue(change);
    vi.resetModules();
    const reopened = await import('./offlineQueue');
    const fetch = vi.fn().mockResolvedValue(new Response('{}'));
    vi.stubGlobal('fetch', fetch);
    expect(await reopened.flush()).toBe(1);
    expect(fetch).toHaveBeenCalledWith(change.url, expect.objectContaining({ body: change.body }));
    expect(reopened.size()).toBe(0);
  });

  it('rejects a save when the transaction aborts after its put request succeeds', async () => {
    const queue = await import('./offlineQueue');
    await queue.enqueue(change);
    const put = IDBObjectStore.prototype.put;
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, ...args) {
      const request = put.apply(this, args);
      request.addEventListener('success', () => this.transaction.abort());
      return request;
    });
    await expect(queue.enqueue({ ...change, body: '{"notes":"new"}' })).rejects.toThrow(/Not saved on this phone/);
    vi.restoreAllMocks();
    vi.resetModules();
    const reopened = await import('./offlineQueue');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}')));
    expect(await reopened.flush()).toBe(1);
  });

  it('retains rejected payloads in IndexedDB after a restart', async () => {
    const queue = await import('./offlineQueue');
    await queue.enqueue(change);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status: 403 })));
    expect(await queue.flush()).toBe(0);
    vi.resetModules();
    const reopened = await import('./offlineQueue');
    expect(await reopened.listFailedMutations()).toEqual([expect.objectContaining({ body: change.body, failure: { reason: 'server-rejected', status: 403 } })]);
  });
});

const edit = (notes: string, team = 'frc254') => ({
  method: 'POST', url: '/api/pit-scouting', headers: {},
  body: JSON.stringify({ event_key: '2026arc', team_key: team, payload: { notes } }),
});

it('replays two edits from the same millisecond in submission order after restart', async () => {
  const queue = await import('./offlineQueue');
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-03-01T15:00:00Z'));
  const random = vi.spyOn(Math, 'random');
  random.mockReturnValue(0.9);
  const old = queue.enqueue(edit('old'));
  random.mockReturnValue(0.1);
  const corrected = queue.enqueue(edit('corrected'));
  await Promise.all([old, corrected]);
  random.mockRestore();
  vi.useRealTimers();
  vi.resetModules();
  const reopened = await import('./offlineQueue');
  const sent: string[] = [];
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)).payload.notes);
    return new Response('{}');
  });
  expect(await reopened.flush()).toBe(2);
  expect(sent).toEqual(['old', 'corrected']);
});

it('keeps HTTP 408 pending across restart and retries the same edit', async () => {
  const queue = await import('./offlineQueue');
  await queue.enqueue(edit('retry'));
  const send = vi.fn().mockResolvedValueOnce(new Response('{}', { status: 408 })).mockResolvedValueOnce(new Response('{}'));
  vi.stubGlobal('fetch', send);
  expect(await queue.flush()).toBe(0);
  expect(await queue.listFailedMutations()).toEqual([]);
  vi.resetModules();
  const reopened = await import('./offlineQueue');
  expect(await reopened.flush()).toBe(1);
  expect(send.mock.calls[1][1].body).toBe(edit('retry').body);
});

it('keeps version 1 writes ahead of new edits, even after a retry', async () => {
  const db = await openIdb('frcmob_offline_queue', 1, { mutations: 'id' });
  const tx = db.transaction('mutations', 'readwrite');
  const done = idbDone(tx);
  const store = tx.objectStore('mutations');
  store.put({ ...edit('later'), id: 'a', queuedAt: '2026-03-02', attempts: 0 });
  store.put({ ...edit('first'), id: 'z', queuedAt: '2026-03-01', attempts: 0 });
  await done;
  db.close();

  const queue = await import('./offlineQueue');
  await queue.enqueue(edit('new'));
  const send = vi.fn().mockResolvedValueOnce(new Response('{}', { status: 503 }));
  vi.stubGlobal('fetch', send);
  expect(await queue.flush()).toBe(0);
  expect(send).toHaveBeenCalledTimes(1);
  vi.resetModules();
  const reopened = await import('./offlineQueue');
  expect((await reopened.listQueuedMutations()).map(row => row.body)).toEqual(
    ['first', 'later', 'new'].map(notes => edit(notes).body),
  );
});

it('leaves the queue readable by a tab or rollback still on the previous build', async () => {
  const queue = await import('./offlineQueue');
  await queue.enqueue(edit('kept'));
  const db = await openIdb('frcmob_offline_queue', 1, { mutations: 'id' });
  const rows = await idbRequest(db.transaction('mutations').objectStore('mutations').getAll());
  db.close();
  expect(rows).toEqual([expect.objectContaining({ body: edit('kept').body })]);
});

// proofs/QueueOrder.lean proves the numbering rule; this checks the code follows it. The clock is
// frozen, so the saved time can't decide the order, and numbers are reused after deliveries.
it('keeps submission order through any mix of saves, deliveries and retries', async () => {
  const queue = await import('./offlineQueue');
  vi.useFakeTimers({ toFake: ['Date'] });
  let state = 2026;
  const next = (below: number) => (state = (state * 48271) % 2147483647) % below;
  let expected: string[] = [];
  let saved = 0;
  for (let step = 0; step < 60; step++) {
    if (next(3) > 0) {
      const notes = `edit ${saved++}`;
      expected.push(notes);
      await queue.enqueue(edit(notes, `frc${saved}`));
    } else {
      const delivered = new Set(expected.filter(() => next(2) === 0));
      vi.stubGlobal('fetch', async (_url: string, init: RequestInit) =>
        new Response('{}', { status: delivered.has(JSON.parse(String(init.body)).payload.notes) ? 200 : 503 }));
      await queue.flush();
      expected = expected.filter((notes) => !delivered.has(notes));
    }
    const rows = await queue.listQueuedMutations();
    expect(rows.map((row) => JSON.parse(row.body ?? '').payload.notes)).toEqual(expected);
  }
  expect(saved).toBeGreaterThan(30);
});
