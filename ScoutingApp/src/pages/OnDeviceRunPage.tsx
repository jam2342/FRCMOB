import { ScoutingViewBar } from '../components/ScoutingViewBar';
import { scoutingViewTitle } from '../components/pageViewBarConfig';
import { SurfaceCard } from '../components/ui/SurfaceCard';
import { SavedRuns } from '../features/onDevice/SavedRuns';
import { OnDeviceRun } from '../features/onDevice/OnDeviceRun';

export function OnDeviceRunPage() {
  return (
    <>
      <ScoutingViewBar />
      <div className="center-page-container">

          <SurfaceCard
            title={scoutingViewTitle('/scouting/record')}
            subtitle="Film or upload a match, then see where each robot went."
            mobileCollapsible={false}
          >
            <OnDeviceRun />
          </SurfaceCard>
          <SavedRuns />

      </div>
    </>
  );
}
