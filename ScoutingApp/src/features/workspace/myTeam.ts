import { getWorkspaceSession } from './workspaceSession';
import { saveStorageText, storageText } from '../../platform/safeStorage';
import { parseTeamKey } from '../../utils/keys';

// "My team" for pages that tailor themselves to one team (Strategy,
// Data Viz). A team that joined a workspace already told us its number there,
// and that wins: a per-device value used to override it, so two phones on the
// same team could disagree about who "my team" was. The per-device value is for
// people without a workspace. Stored as a plain team key.
export const MY_TEAM_STORAGE_KEY = 'scouting_manual_my_team_v1';

export function workspaceTeamKey(): string {
  const number = getWorkspaceSession()?.workspace.frc_team_number;
  return typeof number === 'number' && number > 0 ? `frc${number}` : '';
}

export function readMyTeamKey(): string {
  const fromWorkspace = workspaceTeamKey();
  if (fromWorkspace) return fromWorkspace;
  return parseTeamKey(storageText(MY_TEAM_STORAGE_KEY)) ?? '';
}

// Only people without a workspace keep a per-device choice; a workspace
// member who types another team is looking at it for this visit.
export function saveMyTeamKey(teamKey: string): void {
  if (!workspaceTeamKey()) saveStorageText(MY_TEAM_STORAGE_KEY, teamKey);
}
