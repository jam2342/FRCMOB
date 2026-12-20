import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { BottomSheet } from './BottomSheet';

it('expands, collapses and then dismisses the evidence sheet', () => {
  const close = vi.fn();
  render(<BottomSheet open title="Evidence" snapPoints={[62, 84]} onClose={close}>Report</BottomSheet>);
  const sheet = screen.getByRole('dialog', { name: 'Evidence' });
  const handle = sheet.querySelector('.bs__handle-area')!;
  const drag = (dy: number) => {
    fireEvent.touchStart(handle, { touches: [{ clientY: 200 }] });
    fireEvent.touchMove(handle, { touches: [{ clientY: 200 + dy }] });
    fireEvent.touchEnd(handle);
  };
  drag(-160);
  expect(sheet.style.height).toBe('84vh');
  drag(130);
  expect(sheet.style.height).toBe('62vh');
  expect(close).not.toHaveBeenCalled();
  drag(130);
  expect(close).toHaveBeenCalledOnce();
});
