// The saved calibration doesn't fit this recording. The recorder stops on it: every frame
// after would be placed wrong.
export class CalibrationError extends Error {}
