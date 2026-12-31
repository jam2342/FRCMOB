import { useMediaQuery } from './useMediaQuery';

/* The width the whole product switches layout at. Exported so a component that
   needs the same threshold in a prop — Table's cardBreakpoint, say — spells it
   the same way the hook does instead of repeating the number. */
export const MOBILE_LAYOUT_BREAKPOINT = 1120;

export function useMobileLayout() {
  return useMediaQuery(`(max-width: ${MOBILE_LAYOUT_BREAKPOINT}px)`);
}
