// The one place that asks the browser a media question. Reduced motion alone had five copies,
// and they disagreed on what to do when the browser couldn't answer.
export function matchesMedia(query: string, unknown = false): boolean {
  try {
    return window.matchMedia(query).matches;
  } catch {
    return unknown;
  }
}

// A browser that can't say gets no motion.
export function prefersReducedMotion(): boolean {
  return matchesMedia('(prefers-reduced-motion: reduce)', true);
}
