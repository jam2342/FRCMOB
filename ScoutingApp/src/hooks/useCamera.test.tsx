import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useCamera } from './useCamera';

function gate<T>() {
  let open!: (value: T) => void;
  let fail!: (error: Error) => void;
  const promise = new Promise<T>((resolve, reject) => { open = resolve; fail = reject; });
  return { promise, open, fail };
}

const STEPS = ['prepare', 'permission', 'play'] as const;

function setup() {
  const track = { stop: vi.fn() };
  const gates = { prepare: gate<boolean>(), permission: gate<MediaStream>(), play: gate<void>() };
  const release = { prepare: () => gates.prepare.open(true), permission: () => gates.permission.open({ getTracks: () => [track] } as unknown as MediaStream), play: () => gates.play.open() };
  const getUserMedia = vi.fn(() => gates.permission.promise);
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
  const hook = renderHook(() => useCamera());
  const video = { srcObject: null, play: () => gates.play.promise } as unknown as HTMLVideoElement;
  hook.result.current.videoRef.current = video;
  return { hook, track, gates, release, video, getUserMedia };
}

afterEach(() => vi.unstubAllGlobals());

it('plays once all three steps finish, and closing stops it', async () => {
  const { hook, track, gates, release, video } = setup();
  const opened = hook.result.current.open({ prepare: () => gates.prepare.promise });
  for (const step of STEPS) release[step]();
  expect(await opened).toBe(true);
  expect(video.srcObject).not.toBeNull();
  expect(track.stop).not.toHaveBeenCalled();
  act(() => hook.result.current.close());
  expect(track.stop).toHaveBeenCalledTimes(1);
  expect(video.srcObject).toBeNull();
});

// Every way to leave × every step it can happen in: nothing keeps the camera on.
for (const leave of ['close', 'unmount'] as const) {
  it.each(STEPS)(`${leave} during %s leaves no camera running`, async (during) => {
    const { hook, track, gates, release, getUserMedia } = setup();
    const opened = hook.result.current.open({ prepare: () => gates.prepare.promise });
    for (const step of STEPS) {
      if (step === during) {
        await act(async () => { await Promise.resolve(); });
        if (leave === 'close') hook.result.current.close(); else hook.unmount();
      }
      release[step]();
      await act(async () => { await Promise.resolve(); });
    }
    expect(await opened).toBe(false);
    expect(track.stop.mock.calls.length > 0).toBe(getUserMedia.mock.calls.length > 0);
  });
}

it('a refusal throws, and a refusal after leaving says nothing', async () => {
  const refused = setup();
  const opened = refused.hook.result.current.open();
  refused.gates.permission.fail(new Error('denied'));
  await expect(opened).rejects.toThrow('denied');

  const left = setup();
  const second = left.hook.result.current.open();
  await Promise.resolve();
  left.hook.result.current.close();
  left.gates.permission.fail(new Error('denied'));
  expect(await second).toBe(false);
});
