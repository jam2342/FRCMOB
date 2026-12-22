import { useRef, type RefObject, type TouchEvent } from 'react';

// Keep native scrolling until a downward drag starts at the top of the sheet.
export function useSwipeDismiss(ref: RefObject<HTMLElement | null>, dismiss: () => void) {
  const gesture = useRef<{ x: number; y: number; time: number; vertical: boolean } | null>(null);

  function reset() {
    gesture.current = null;
    const sheet = ref.current;
    if (!sheet) return;
    sheet.removeAttribute('data-pulling');
    sheet.style.removeProperty('transition');
    sheet.style.removeProperty('translate');
  }

  function onTouchStart(event: TouchEvent) {
    reset();
    if (event.touches.length !== 1 || (ref.current?.scrollTop ?? 0) > 0) return;
    const touch = event.touches[0];
    gesture.current = { x: touch.clientX ?? 0, y: touch.clientY, time: event.timeStamp, vertical: false };
  }

  function onTouchMove(event: TouchEvent) {
    const start = gesture.current;
    const sheet = ref.current;
    if (!start || !sheet) return;
    if (event.touches.length !== 1) return reset();
    const touch = event.touches[0];
    const dy = touch.clientY - start.y;
    if (!start.vertical) {
      const dx = Math.abs(touch.clientX - start.x);
      if (Math.max(dx, Math.abs(dy)) < 8) return;
      if (dy <= dx || sheet.scrollTop > 0) return reset();
      start.vertical = true;
    }
    sheet.dataset.pulling = '';
    sheet.style.transition = 'none';
    sheet.style.translate = '0 ' + Math.max(0, dy) + 'px';
  }

  function onTouchEnd(event: TouchEvent) {
    const start = gesture.current;
    if (!start) return;
    gesture.current = null;
    const touch = event.changedTouches[0];
    const dy = touch.clientY - start.y;
    const dx = Math.abs((touch.clientX ?? 0) - start.x);
    const flick = dy > 30 && dy > (event.timeStamp - start.time) * 0.65;
    if (dy > dx && (dy > 60 || flick)) dismiss();
    else reset();
  }

  return { onTouchStart, onTouchMove, onTouchEnd, onTouchCancel: reset };
}
