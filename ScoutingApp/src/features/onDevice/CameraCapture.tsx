import { useCallback, useState } from 'react';
import { messageOf } from '../../utils/messageOf';
import { useCamera } from '../../hooks/useCamera';

// Live camera preview + still-frame capture for the on-device flow. A scout points the
// phone at the field and captures a frame to calibrate against (or, later, records the
// match). Falls back gracefully where getUserMedia is unavailable — the calibration page
// still accepts a file upload. (Not headless-testable: no camera in CI/jsdom.)

type Props = {
  // Receives a JPEG data URL of the captured frame.
  onCapture: (dataUrl: string) => void;
};

export function CameraCapture({ onCapture }: Props) {
  const { videoRef, open, close } = useCamera();
  const [active, setActive] = useState(false);
  const [error, setError] = useState('');

  const stop = useCallback(() => {
    close();
    setActive(false);
  }, [close]);

  const start = useCallback(async () => {
    setError('');
    try {
      if (await open({ missing: 'No camera here. Upload a frame instead.' })) setActive(true);
    } catch (err) {
      setError(messageOf(err, 'Couldn\'t open the camera.'));
    }
  }, [open]);

  const capture = useCallback(() => {
    const video = videoRef.current;
    if (!video || !video.videoWidth) return;
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(video, 0, 0);
    onCapture(canvas.toDataURL('image/jpeg', 0.92));
  }, [onCapture, videoRef]);

  return (
    <div className="camera-capture">
      {error ? <p className="field-calibration__error">{error}</p> : null}
      <video
        ref={videoRef}
        playsInline
        muted
        style={{ maxWidth: '100%', display: active ? 'block' : 'none', borderRadius: 8 }}
      />
      <div className="odr-actions">
        {!active ? (
          <button type="button" className="center-btn ghost" onClick={start}>
            Use camera
          </button>
        ) : (
          <>
            <button type="button" className="center-btn" onClick={capture}>
              Capture frame
            </button>
            <button type="button" className="center-btn ghost" onClick={stop}>
              Stop camera
            </button>
          </>
        )}
      </div>
    </div>
  );
}
