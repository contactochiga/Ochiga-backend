// Household overrides may restrict an existing platform grant, never elevate it.
export const HOUSEHOLD_PERMISSION_KEYS = ["devices.read","devices.control","cameras.view","visitors.create","visitors.manage","wallets.read","wallets.manage","services.read","services.pay","community.read","community.write"] as const;
const allowed = new Set<string>(HOUSEHOLD_PERMISSION_KEYS);
export function householdDeniedPermissions(overrides: unknown, status: unknown): string[] {
  if(status !== "active") return [...HOUSEHOLD_PERMISSION_KEYS];
  if(!overrides || typeof overrides !== "object" || Array.isArray(overrides)) return [];
  return Object.entries(overrides).filter(([key,value])=>allowed.has(key)&&value===false).map(([key])=>key);
}
export function householdPermissionDenied(actor: {household_denied_permissions?:string[]}|null|undefined, permission:string):boolean {
  return actor?.household_denied_permissions?.includes(permission)===true;
}
