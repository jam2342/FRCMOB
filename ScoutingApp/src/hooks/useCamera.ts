import { useCallback, useEffect, useRef } from 'react';

type OpenOptions = {
  missing?: string;
  size?: MediaTrackConstraints;
  // Runs first, inside the same request, so closing during it cancels the camera too.
  prepare?: () => Promise<boolean>;
};

// The phone's back camera in a <video>. `open` resolves true once it plays and false if it was
// closed or the page left while the permission question was up; it throws when the camera can't
// open. However it ends, no stream is left running: a live one keeps the camera light on and
// drains the battery a scout needs all day.
export function useCamera() {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const requestRef = useRef(0);

  const close = useCallback(() => {
    requestRef.current += 1;
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
  }, []);

  const open = useCallback(async ({ missing = 'No camera on this device.', size, prepare }: OpenOptions = {}): Promise<boolean> => {
    const request = ++requestRef.current;
    const current = () => requestRef.current === request;
    if (prepare && !(await prepare())) return false;
    if (!current()) return false;
    if (!navigator.mediaDevices?.getUserMedia) throw new Error(missing);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', ...size }, audio: false });
      if (!current()) {
        stream.getTracks().forEach((track) => track.stop());
        return false;
      }
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      return current();
    } catch (error) {
      if (!current()) return false;
      close();
      throw error;
    }
  }, [close]);

  useEffect(() => close, [close]);

  return { videoRef, open, close };
}
