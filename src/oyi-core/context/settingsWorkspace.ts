// Workspace is presentation context only; never an authority or device target.
const sections = {
 "Overview": ["Overview", "Choose a configuration category from Settings."],
 "Account": ["Account", "Manage your profile and account details."],
 "Home & Household": ["Home & Household", "Manage household membership and authorized permissions for the active home."],
 "Privacy & Security": ["Privacy & Security", "Review account security and verification information."],
 "Notifications": ["Notifications", "Manage account notification delivery preferences by category."],
 "Proximity Awareness": ["Proximity Awareness", "Review and manage supported proximity awareness preferences."],
 "Devices & Spaces": ["Devices & Spaces", "Discover devices, assign rooms and manage favorites for your active home."],
 "Connected Systems": ["Connected Systems", "Manage supported provider connections and synchronization."],
 "System Preferences": ["System Preferences", "Manage supported system preferences, including Oyi voice input."],
 "Help & Support": ["Help & Support", "Find help and support options."],
} as const;
type Category = keyof typeof sections;
export function normalizeSettingsWorkspace(surface: unknown, context: Record<string, any>) {
 if(surface!=="consumer")return null;
 const slot=context.conversation_context?.settings_workspace;
 if(!slot || typeof slot.category!=="string" || !Object.prototype.hasOwnProperty.call(sections,slot.category))return null;
 const route=String(slot.route||"").split("?")[0];
 if(!["/settings","/settings/devices","/settings/proximity","/settings/connected-systems","/settings/support"].includes(route))return null;
 const category=slot.category as Category;
 const expected:Record<string,Category>={"/settings/devices":"Devices & Spaces","/settings/proximity":"Proximity Awareness","/settings/connected-systems":"Connected Systems","/settings/support":"Help & Support"};
 if(expected[route]&&expected[route]!==category)return null;
 if(route==="/settings"&&Object.values(expected).includes(category))return null;
 return {category,route,authority:"context_only" as const};
}
export function settingsWorkspaceGuidance(surface:unknown,context:Record<string,any>,message:unknown):string|null {
 const workspace=normalizeSettingsWorkspace(surface,context);
 if(!workspace)return null;
 const text=String(message||"").trim().replace(/^(?:oyi[, :]\s*)?(?:please\s+)?/i,"").replace(/[.!?]+$/,"").trim();
 // Exact contextual guidance questions only. Explicit operational requests
 // and preference mutations continue through the existing governed runtime.
 if(!/^(?:what can i (?:do|change|configure|manage) here|what is this (?:page|section|setting) (?:for|about)|where am i|how (?:do i|can i) use this (?:page|section)|show me what i can do here)$/i.test(text))return null;
 return "You’re in Settings → "+sections[workspace.category][0]+". "+sections[workspace.category][1]+" Available controls depend on your account and home permissions. I haven't changed any settings.";
}
