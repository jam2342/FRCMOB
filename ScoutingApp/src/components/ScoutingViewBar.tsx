import { PageViewBar } from './PageViewBar';
import { SCOUTING_VIEWS } from './pageViewBarConfig';

// Every scouting page opens with this one menu, in the same form: tabs on wide screens, one
// dropdown on phones.
export function ScoutingViewBar() {
  return <PageViewBar items={SCOUTING_VIEWS} className="scouting-page-view-bar" />;
}
