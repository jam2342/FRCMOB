import { act, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MoreSheet } from './MoreSheet';

function MoreSheetHarness() {
  const [open, setOpen] = useState(false);
  return (
    <MemoryRouter>
      <button type="button" onClick={() => setOpen(true)}>Open more</button>
      <MoreSheet open={open} onClose={() => setOpen(false)} />
    </MemoryRouter>
  );
}

describe('MoreSheet', () => {
  afterEach(() => {
    vi.useRealTimers();
    document.body.style.overflow = '';
  });

  it('picking a page closes the sheet in the same frame, with no slide-down over the new page', () => {
    vi.useFakeTimers();
    render(<MoreSheetHarness />);
    fireEvent.click(screen.getByRole('button', { name: 'Open more' }));
    expect(screen.getByRole('dialog')).toBeTruthy();
    fireEvent.click(screen.getByRole('link', { name: /Compare/ }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.querySelector('.ms__backdrop')).toBeNull();
  });

  it('traps focus, closes on Escape, and restores the opener', () => {
    vi.useFakeTimers();
    render(<MoreSheetHarness />);
    const opener = screen.getByRole('button', { name: 'Open more' });
    opener.focus();
    fireEvent.click(opener);

    const dialog = screen.getByRole('dialog', { name: 'Pages' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(screen.getByRole('link', { name: 'My Team' })).toHaveFocus();
    expect(document.body.style.overflow).toBe('hidden');

    // Settings is the last link: Privacy and Terms live in every page's footer.
    const lastLink = screen.getByRole('link', { name: 'Settings' });
    lastLink.focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(screen.getByRole('link', { name: 'My Team' })).toHaveFocus();

    fireEvent.keyDown(document, { key: 'Escape' });
    act(() => vi.advanceTimersByTime(200));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
    expect(document.body.style.overflow).toBe('');
  });

  it('a drag down inside a scrolled sheet scrolls it back up; only a drag from the top closes it', () => {
    vi.useFakeTimers();
    render(<MoreSheetHarness />);
    fireEvent.click(screen.getByRole('button', { name: 'Open more' }));
    const sheet = screen.getByRole('dialog', { name: 'Pages' });
    const drag = () => {
      fireEvent.touchStart(sheet, { touches: [{ clientY: 100 }] });
      fireEvent.touchEnd(sheet, { changedTouches: [{ clientY: 220 }] });
      act(() => vi.advanceTimersByTime(200));
    };
    sheet.scrollTop = 200;
    drag();
    expect(screen.getByRole('dialog', { name: 'Pages' })).toBeInTheDocument();
    sheet.scrollTop = 0;
    drag();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('tracks a vertical drag, resets on cancel and ignores sideways swipes', () => {
    vi.useFakeTimers();
    render(<MoreSheetHarness />);
    fireEvent.click(screen.getByRole('button', { name: 'Open more' }));
    const sheet = screen.getByRole('dialog');
    const start = () => fireEvent.touchStart(sheet, { touches: [{ clientX: 20, clientY: 20 }] });
    start();
    fireEvent.touchMove(sheet, { touches: [{ clientX: 20, clientY: 125 }] });
    expect(sheet.style.translate).toBe('0 105px');
    fireEvent.touchCancel(sheet);
    expect(sheet.style.translate).toBe('');
    start();
    const diagonal = [{ clientX: 200, clientY: 100 }];
    fireEvent.touchMove(sheet, { touches: diagonal });
    fireEvent.touchEnd(sheet, { changedTouches: diagonal });
    act(() => vi.advanceTimersByTime(250));
    expect(sheet).toBeInTheDocument();
  });
});
