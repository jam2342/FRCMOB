import { useCallback, useEffect, useRef, useState } from 'react';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import './BottomSheet.css';

interface BottomSheetProps {
  open: boolean;
  onClose: () => void;
  children: React.ReactNode;
  title?: string;
  /** Snap points as percentages of viewport height (e.g. [40, 80]) */
  snapPoints?: number[];
  className?: string;
}

export function BottomSheet({
  open,
  onClose,
  children,
  title,
  snapPoints = [50],
  className,
}: BottomSheetProps) {
  const sheetRef = useRef<HTMLDivElement>(null);
  useFocusTrap(sheetRef, open);
  const [currentSnap, setCurrentSnap] = useState(0);
  const [dragOffset, setDragOffset] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const dragging = useRef(false);
  const startY = useRef(0);
  const distance = useRef(0);

  useEffect(() => {
    if (!open) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousOverflow;
      dragging.current = false;
      setCurrentSnap(0);
      setDragOffset(0);
      setIsDragging(false);
    };
  }, [open]);

  // Close on Escape
  useEffect(() => {
    if (!open) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open, onClose]);

  const handleTouchStart = useCallback((e: React.TouchEvent) => {
    dragging.current = true;
    setIsDragging(true);
    startY.current = e.touches[0].clientY;
    distance.current = 0;
  }, []);

  const handleTouchMove = useCallback((e: React.TouchEvent) => {
    if (!dragging.current) return;
    const deltaY = e.touches[0].clientY - startY.current;
    distance.current = deltaY;
    const next = snapPoints[currentSnap + 1];
    const travel = next ? (next - snapPoints[currentSnap]) * window.innerHeight / 100 : 30;
    setDragOffset(Math.max(deltaY, -travel));
  }, [currentSnap, snapPoints]);

  const handleTouchEnd = useCallback(() => {
    if (!dragging.current) return;
    dragging.current = false;
    setIsDragging(false);

    if (distance.current > 100) {
      // Dragged down enough → close or go to lower snap
      if (currentSnap === 0) {
        onClose();
      } else {
        setCurrentSnap((s) => Math.max(0, s - 1));
      }
    } else if (distance.current < -40 && currentSnap < snapPoints.length - 1) {
      // Dragged up → go to higher snap
      setCurrentSnap((s) => Math.min(snapPoints.length - 1, s + 1));
    }
    setDragOffset(0);
  }, [currentSnap, snapPoints, onClose]);

  if (!open) return null;

  const snapHeight = snapPoints[currentSnap] ?? 50;

  return (
    <div className="bs__backdrop" onClick={onClose}>
      <div
        ref={sheetRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        className={`bs ${className || ''}`}
        style={{
          height: dragOffset < 0 ? `calc(${snapHeight}vh + ${-dragOffset}px)` : `${snapHeight}vh`,
          transform: dragOffset > 0 ? `translateY(${dragOffset}px)` : undefined,
          transition: isDragging ? 'none' : undefined,
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="bs__handle-area"
          onTouchStart={handleTouchStart}
          onTouchMove={handleTouchMove}
          onTouchEnd={handleTouchEnd}
          onTouchCancel={() => {
            dragging.current = false;
            setIsDragging(false);
            setDragOffset(0);
          }}
        >
          <div className="bs__handle" />
        </div>
        {title && (
          <div className="bs__header">
            <h3 className="bs__title">{title}</h3>
            <button className="bs__close" onClick={onClose} aria-label="Close">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          </div>
        )}
        <div className="bs__content">{children}</div>
      </div>
    </div>
  );
}
