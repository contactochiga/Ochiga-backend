// Shared aliases already used by CapabilityService. Never add write grants.
export const READ_PERMISSION_ALIASES: Readonly<Record<string, readonly string[]>> = {
 "wallet.read": ["wallets.read"],
 "maintenance.read": ["support.read"],
 "visitors.read": ["visitors.create", "visitors.manage"],
 "security.read": ["support.read", "visitors.manage", "cameras.view"],
 "utilities.read": ["services.read", "wallets.read"],
 "scenes.read": ["devices.read"],
 "automations.read": ["devices.read"],
 "messages.read": ["community.read"],
};
export function permissionAliases(permission:string):readonly string[]{
 return [permission,...(READ_PERMISSION_ALIASES[permission]||[])];
}
// Home projection uses the already-filtered authenticated permission snapshot.
// For sensitive household domains require the primary backing grant for aliases;
// an alternate unrelated grant cannot restore a household-denied read.
const HOME_BACKING:Readonly<Record<string,readonly string[]>>={
 "wallet.read":["wallets.read"],"maintenance.read":["support.read"],
 "utilities.read":["services.read"],"visitors.read":["visitors.create","visitors.manage"],
 "scenes.read":["devices.read"],"automations.read":["devices.read"],
 "security.read":[],"messages.read":["community.read"],
};
export function projectHomeReadPermissions(permissions:readonly string[],denied:readonly string[]=[]):string[]{
 const base=permissions.filter(p=>!denied.includes(p));
 const result=new Set(base);
 for(const [permission,backing] of Object.entries(HOME_BACKING)){
  if(denied.includes(permission)||backing.some(p=>denied.includes(p))){result.delete(permission);continue;}
  if(backing.some(p=>base.includes(p)))result.add(permission);
 }
 return [...result];
}
