import { ChevronDownIcon } from './ui/Icons';

type ShowMoreProps = {
  noun: string;
  shown: number;
  total: number;
  onMore: () => void;
  icon?: boolean;
};

// The button under a long list that loads the next chunk. Gone once everything is shown.
export function ShowMore({ noun, shown, total, onMore, icon = false }: ShowMoreProps) {
  if (total <= shown) return null;
  return (
    <div className="center-actions-row">
      <button type="button" className="center-btn ghost" onClick={onMore}>
        {icon ? <><ChevronDownIcon className="icon-inline" />{' '}</> : null}Show More {noun} ({shown}/{total})
      </button>
    </div>
  );
}
