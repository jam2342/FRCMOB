import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useEventNames } from '../hooks/useEventNames';
import QRCode from 'qrcode';
import { Button, Chip, FieldTextarea, Modal } from '../components/ui/primitives';
import type { SavedScoutingEntry } from './scoutingPage.types';
import { normalizeEntry, scoutingTeamLabel } from './scoutingPage.helpers';
import {
  encodeEntryForQr,
  decodeEntryFromQr,
  encodeRoomKeyForQr,
  isQrEntryString,
  parseRoomKeyFromQr,
} from './qrUtils';
import styles from './QrShareModals.module.css';
import { MISSING } from '../utils/formatValue';
import { normalizeKey } from '../utils/keys';
import { copyText } from '../utils/clipboard';
import { messageOf } from '../utils/messageOf';
import { useCamera } from '../hooks/useCamera';

// These three modals are conditionally mounted by ScoutingPage, so `open` is
// always true here and every prop signature is unchanged — nothing at the call
// site moves. What changed is that the overlay, Escape handling, focus trap,
// focus restore, scroll lock and portal now come from Modal instead of being
// hand-rolled three times with none of the last four.

// A QR code is dark-on-white because that is what scanners are built to read.
// These two are deliberately not tokens: theming them would render a light
// code on a dark ground in dark mode and cost real scans at an event.
const QR_COLORS = { dark: '#0f172a', light: '#ffffff' };
const QR_WIDTH = 280;
const QR_FAILED = 'Couldn\'t make the QR code.';

type BarcodeDetectorCtor = new (options?: { formats?: string[] }) => {
  detect(image: ImageBitmapSource): Promise<Array<{ rawValue?: string }>>;
};

type WindowWithBarcodeDetector = Window & typeof globalThis & {
  BarcodeDetector?: BarcodeDetectorCtor;
};

function useCopyFlag() {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const flag = useCallback((success: boolean) => {
    setCopied(success);
    if (timer.current) clearTimeout(timer.current);
    timer.current = success ? setTimeout(() => setCopied(false), 2000) : null;
  }, []);

  return [copied, flag] as const;
}

// The code itself, its text as a fallback, and Copy. `payload` is empty while it's being made.
function QrCodeModal({ title, payload, error, meta, hint, copyLabel, textLabel, showSize = false, onClose }: {
  title: string;
  payload: string;
  error: string;
  meta: ReactNode;
  hint: ReactNode;
  copyLabel: string;
  textLabel: string;
  showSize?: boolean;
  onClose: () => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [drawError, setDrawError] = useState('');
  const [copied, flagCopied] = useCopyFlag();
  const [copyFailed, setCopyFailed] = useState(false);
  const errorText = error || drawError;

  useEffect(() => {
    if (!payload || !canvasRef.current) return undefined;
    let cancelled = false;
    QRCode.toCanvas(canvasRef.current, payload, {
      width: QR_WIDTH,
      margin: 2,
      errorCorrectionLevel: payload.length > 1000 ? 'L' : payload.length > 600 ? 'M' : 'Q',
      color: QR_COLORS,
    }).catch((err: unknown) => {
      if (!cancelled) setDrawError(messageOf(err, QR_FAILED));
    });
    return () => { cancelled = true; };
  }, [payload]);

  const handleCopyText = async () => {
    const ok = await copyText(payload);
    setCopyFailed(!ok);
    flagCopied(ok);
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={title}
      footer={
        <>
          {showSize ? <span className={styles.size}>{payload ? `${payload.length} chars` : ''}</span> : null}
          <Button variant="primary" onClick={handleCopyText} disabled={!payload}>
            {copied ? 'Copied!' : copyLabel}
          </Button>
        </>
      }
    >
      <div className={styles.meta}>{meta}</div>

      {errorText ? (
        <p className={`${styles.status} ${styles.statusError}`} role="alert">{errorText}</p>
      ) : (
        <div className={styles.canvasWrap}>
          <canvas ref={canvasRef} />
        </div>
      )}

      {copyFailed ? <><p role="alert">Couldn't copy. Select the text below.</p><FieldTextarea label={textLabel} readOnly value={payload} onFocus={(event) => event.target.select()} /></> : null}

      <p className={styles.hint}>{hint}</p>
    </Modal>
  );
}

export function QrShareModal({ entry, onClose }: { entry: SavedScoutingEntry; onClose: () => void }) {
  const eventDisplayName = useEventNames();
  const [payload, setPayload] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    encodeEntryForQr(entry)
      .then((encoded) => { if (!cancelled) setPayload(encoded); })
      .catch((err: unknown) => { if (!cancelled) setError(messageOf(err, QR_FAILED)); });
    return () => { cancelled = true; };
  }, [entry]);

  return (
    <QrCodeModal
      title="Share Entry via QR"
      payload={payload}
      error={error}
      showSize
      copyLabel="Copy as Text"
      textLabel="Shared entry text"
      onClose={onClose}
      meta={<>
        <Chip>{scoutingTeamLabel(entry.team_key)}</Chip>
        <Chip>{entry.match_display}</Chip>
        <Chip tone="accent">{eventDisplayName(entry.event_key)}</Chip>
      </>}
      hint={'Scan it from another phone, or tap "Import via QR" there.'}
    />
  );
}

export function RoomQrModal({ roomKey, onClose }: { roomKey: string; onClose: () => void }) {
  const payload = encodeRoomKeyForQr(normalizeKey(roomKey)) || '';
  return (
    <QrCodeModal
      title="Scouting Room QR"
      payload={payload}
      error={payload ? '' : 'Invalid room key.'}
      copyLabel="Copy QR Text"
      textLabel="Room code text"
      onClose={onClose}
      meta={<Chip tone="accent" dot>Room: {normalizeKey(roomKey) || MISSING}</Chip>}
      hint={<>Teammates can use <strong>Scan QR Code</strong> in Scouting Room to join this room.</>}
    />
  );
}

/* ================================================================== */
/*  QR Import Modal – Scan or paste a QR code to import an entry      */
/* ================================================================== */

export function QrImportModal({
  onImport,
  onClose,
  existingIds,
  onRoomJoin,
}: {
  onImport: (entry: SavedScoutingEntry) => void;
  onClose: () => void;
  existingIds: Set<string>;
  onRoomJoin?: (roomKey: string) => Promise<void> | void;
}) {
  const [pasteText, setPasteText] = useState('');
  const [errorText, setErrorText] = useState('');
  const [successText, setSuccessText] = useState('');
  const [scanning, setScanning] = useState(false);
  const { videoRef, open: openCamera, close: closeCamera } = useCamera();
  const scanIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const stopCamera = useCallback(() => {
    if (scanIntervalRef.current) {
      clearInterval(scanIntervalRef.current);
      scanIntervalRef.current = null;
    }
    closeCamera();
    setScanning(false);
  }, [closeCamera]);

  useEffect(() => () => {
    if (scanIntervalRef.current) clearInterval(scanIntervalRef.current);
  }, []);

  async function processQrString(text: string) {
    setErrorText('');
    setSuccessText('');
    if (isQrEntryString(text)) {
      const raw = await decodeEntryFromQr(text);
      if (!raw) {
        setErrorText('Couldn\'t read that code.');
        return;
      }
      const entry = normalizeEntry(raw);
      if (!entry) {
        setErrorText('Decoded data is not a valid scouting entry.');
        return;
      }

      // Check for duplicate — use match_key + team_key + scout_profile as natural key
      const naturalKey = `${entry.match_key}__${entry.team_key}__${entry.scout_profile}`;
      const isDuplicate = existingIds.has(naturalKey);
      if (isDuplicate) {
        setErrorText(`Entry for ${entry.team_label} in ${entry.match_display} by ${entry.scout_profile} already exists.`);
        return;
      }

      stopCamera();
      onImport(entry);
      setSuccessText(`Imported: ${entry.team_label} · ${entry.match_display} · ${entry.scout_profile}`);
      return;
    }

    if (onRoomJoin) {
      const roomKey = parseRoomKeyFromQr(text);
      if (roomKey) {
        try {
          stopCamera();
          await onRoomJoin(roomKey);
        } catch (err) {
          setErrorText((err as Error).message || `Couldn't join room ${roomKey}.`);
        }
        return;
      }
      setErrorText('Not a scouting report or room code.');
      return;
    }

    setErrorText('Not a valid FRCMOB scouting entry QR code.');
  }

  function handlePasteSubmit() {
    const text = pasteText.trim();
    if (!text) return;
    void processQrString(text);
  }

  async function startCamera() {
    setErrorText('');
    setScanning(true);
    try {
      if (!await openCamera({ size: { width: { ideal: 640 }, height: { ideal: 480 } } })) return;

      const BarcodeDetector = (window as WindowWithBarcodeDetector).BarcodeDetector;
      if (BarcodeDetector) {
        const detector = new BarcodeDetector({ formats: ['qr_code'] });
        scanIntervalRef.current = setInterval(async () => {
          if (!videoRef.current || videoRef.current.readyState < 2) return;
          try {
            const barcodes = await detector.detect(videoRef.current);
            if (barcodes.length > 0 && barcodes[0].rawValue) {
              void processQrString(barcodes[0].rawValue);
            }
          } catch { /* scan frame failed, retry */ }
        }, 350);
      } else {
        // No BarcodeDetector — show camera but user must use paste
        setErrorText('Can\'t scan in this browser. Use "Paste Code", or try Chrome.');
      }
    } catch (err) {
      setScanning(false);
      const msg = (err as Error).message || 'Camera access denied.';
      setErrorText(`Camera error: ${msg}`);
    }
  }

  if (successText) {
    return (
      <Modal
        open
        onClose={onClose}
        title={onRoomJoin ? 'Import / Join via QR' : 'Import via QR'}
        footer={<Button variant="primary" onClick={onClose}>Done</Button>}
      >
        <div className={styles.successBody}>
          <p className={`${styles.status} ${styles.statusSuccess}`} role="status">{successText}</p>
        </div>
      </Modal>
    );
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={onRoomJoin ? 'Import / Join via QR' : 'Import via QR'}
      footer={<Button variant="primary" onClick={handlePasteSubmit} disabled={!pasteText.trim()}>Import</Button>}
    >
      <div className={styles.scanSection}>
        {scanning ? (
          <div className={styles.videoWrap}>
            <video ref={videoRef} playsInline muted className={styles.video} />
            <div className={styles.scanOverlay} />
            <Button variant="quiet" onClick={stopCamera} fullWidth>
              Stop Camera
            </Button>
          </div>
        ) : (
          <Button onClick={startCamera} fullWidth>
            Scan with Camera
          </Button>
        )}
      </div>

      <div className={styles.divider}>OR</div>

      <div className={styles.pasteSection}>
        <FieldTextarea
          label={onRoomJoin ? 'Paste the shared entry or room code' : 'Paste the shared code'}
          rows={3}
          value={pasteText}
          onChange={(e) => setPasteText(e.target.value)}
          placeholder={onRoomJoin ? 'FRCMOB1:eJy0k… or room-abc123' : 'FRCMOB1:eJy0k…'}
        />
      </div>

      {errorText ? (
        <p className={`${styles.status} ${styles.statusError}`} role="alert">{errorText}</p>
      ) : null}
    </Modal>
  );
}
