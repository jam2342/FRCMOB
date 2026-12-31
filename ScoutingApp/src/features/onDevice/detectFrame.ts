import { SEASON } from '../../config/season';
import { summarizeInferenceTelemetry, type InferenceTelemetry } from './benchmark';
import { readBumperColour } from './bumperColour';
import { detectRobots, type Detector } from './detector';
import { fieldRoi } from './fieldCrop';
import { type Mat3 } from './homography';
import { captureRobotThumbs } from './robotThumb';
import { type RawDetection } from './simpleTracker';

export type CapturedFrame = { timeSec: number; detections: RawDetection[]; homography: Mat3 };

type DetectFrameInput = {
  detector: Detector;
  // The frame, already drawn. It must stay on the canvas until this resolves.
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  homography: Mat3;
  timeSec: number;
  // Unset: the loaded model's own cutoff (modelArtifact.ts), tuned per model.
  confThreshold?: number;
  // Every inference time of this run, for the telemetry summary.
  samples: number[];
  onTelemetry?: (telemetry: InferenceTelemetry) => void;
  isCurrent: () => boolean;
};

// One frame through the detector, the same for the live camera and an uploaded clip.
// Null once the run it belonged to has been stopped or replaced.
export async function detectFrame(input: DetectFrameInput): Promise<CapturedFrame | null> {
  const { detector, canvas, ctx, homography, timeSec, samples, isCurrent } = input;
  const { width, height } = canvas;
  const started = performance.now();
  const boxes = await detectRobots(detector, canvas, width, height, {
    confThreshold: input.confThreshold ?? detector.confThreshold,
    roi: fieldRoi(homography, width, height, SEASON.fieldLengthM, SEASON.fieldWidthM),
  });
  samples.push(performance.now() - started);
  input.onTelemetry?.(summarizeInferenceTelemetry(samples, detector.modelVersion, detector.executionProvider));
  if (!isCurrent()) return null;
  const detections: RawDetection[] = boxes.map((b) => {
    const bbox: [number, number, number, number] = [b.x1, b.y1, b.x2, b.y2];
    return { bbox, confidence: b.score, colour: readBumperColour(ctx, bbox, width, height) };
  });
  const thumbs = await captureRobotThumbs(canvas, detections.map((d) => d.bbox));
  thumbs.forEach((thumb, i) => {
    if (thumb) detections[i].thumb = thumb;
  });
  return isCurrent() ? { timeSec, detections, homography } : null;
}
