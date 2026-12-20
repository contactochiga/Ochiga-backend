// This is a registry count, never observation of who is physically at home.
export function facilityOccupancyIntent(raw: string): boolean {
  return /^(?:oyi[,:]?\s+)?(?:please\s+)?(?:show(?: me)?|give me|check|summari[sz]e)\s+(?:(?:an?|the)\s+)?(?:(?:current|building|facility|estate)\s+)?occupancy(?:\s+summary)?(?:\s+for\s+(?:this|the|my|our)\s+(?:facility|estate))?[?.!]*$/i.test(raw.trim());
}
