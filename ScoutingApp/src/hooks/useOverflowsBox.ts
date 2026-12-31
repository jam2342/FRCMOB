import { useLayoutEffect, useRef, useState } from 'react';

// A table never scrolls sideways inside its card. Four did on a 1366px desktop (Team Center's
// schedule needed 611px in a 371px column, Compare 977 in 782), cutting columns off at the card
// edge with nothing saying more was there. True when the box's table doesn't fit, so the caller
// shows another layout; false again once the box is wide enough for the table.
export function useOverflowsBox(enabled: boolean, shape: string | number) {
  const boxRef = useRef<HTMLDivElement | null>(null);
  const neededRef = useRef(0);
  const [overflows, setOverflows] = useState(false);

  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!enabled || !box) return undefined;
    const measure = () => {
      const table = box.querySelector('table');
      if (table) {
        const needed = table.scrollWidth;
        if (needed > box.clientWidth + 1) {
          neededRef.current = needed;
          setOverflows(true);
        }
      } else if (box.clientWidth >= neededRef.current) {
        setOverflows(false);
      }
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, [enabled, overflows, shape]);

  return { boxRef, overflows: enabled && overflows };
}
