import { isTeamKey, uniqueKeys } from '../utils/keys';

// Compare hands its teams over as ?teams=frc1,frc2,frc3.
export function teamsFromParam(raw: string | null): [string, string, string] {
  const keys = uniqueKeys((raw || '').split(','), isTeamKey);
  return [keys[0] || '', keys[1] || '', keys[2] || ''];
}
