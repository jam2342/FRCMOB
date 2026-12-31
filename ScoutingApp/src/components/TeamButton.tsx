import type { ComponentPropsWithoutRef } from 'react';
import { normalizeKey } from '../utils/keys';

type TeamButtonProps = Omit<ComponentPropsWithoutRef<'button'>, 'type' | 'onClick'> & {
  teamKey: string;
  eventKey: string;
  onOpen: (teamKey: string) => void;
};

// A team you can open. Hover, focus or a long press shows the quick look first (TeamPeek.tsx).
export function TeamButton({ teamKey, eventKey, onOpen, className = 'center-inline-link', ...rest }: TeamButtonProps) {
  return (
    <button
      {...rest}
      type="button"
      className={className}
      data-team-peek={normalizeKey(teamKey)}
      data-team-peek-event={eventKey}
      onClick={() => onOpen(teamKey)}
    />
  );
}
