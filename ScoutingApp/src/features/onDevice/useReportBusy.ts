import { useEffect, useRef } from 'react';

// Tells the parent whether a capture is running, and that it isn't once this unmounts.
export function useReportBusy(busy: boolean, onChange?: (busy: boolean) => void): void {
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  useEffect(() => {
    onChangeRef.current?.(busy);
  }, [busy]);
  useEffect(() => () => onChangeRef.current?.(false), []);
}
