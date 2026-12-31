import { saveStorageText, storageText } from '../platform/safeStorage';

// The name a scout typed on this phone, for when they aren't in a workspace.
const SCOUT_PROFILE_STORAGE = 'scouting_manual_profile_v1';

export function readScoutProfile(): string {
  return storageText(SCOUT_PROFILE_STORAGE);
}

export function saveScoutProfile(name: string): void {
  saveStorageText(SCOUT_PROFILE_STORAGE, name);
}
