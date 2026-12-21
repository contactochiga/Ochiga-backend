export type InventoryFilter = "all" | "enabled" | "paused";

export function facilityAutomationInventoryIntent(value: string): InventoryFilter | null {
  const prompt = value.replace(/[‘’]/g, "'").replace(/^(?:show(?: me)?|list|check|summari[sz]e) (?:the )?(?:facility|estate)'s /i, (prefix) => prefix.replace(/(?:the )?(?:facility|estate)'s $/i, ""))
    .replace(/^(?:oyi[,:]?\s+)?(?:please\s+)?(?:(?:can|could|would) you\s+)?/i, "");
  const suffix = "(?: (?:for|in|across|at) (?:this |the |my |our )?(?:estate|facility))?(?: right now)?[?.!]*$";
  const list = new RegExp("^(?:show(?: me)?|list|check|summari[sz]e) (?:(?:the |my |our )?)(?:(active|enabled|paused|disabled) )?(?:facility |estate )?(?:automations?|automation rules?)" + suffix, "i");
  const state = new RegExp("^(?:which|what) (?:facility |estate )?(?:automations?|automation rules?) (?:is|are) (?:(?:currently|still) )?(active|enabled|paused|disabled)" + suffix, "i");
  const overview = new RegExp("^(?:show(?: me)?|check|what is|what's) (?:the )?(?:facility |estate )?automation (?:status|overview)" + suffix, "i");
  const match = prompt.match(list) || prompt.match(state);
  if (!match) return overview.test(prompt) ? "all" : null;
  const filter = match[1]?.toLowerCase();
  return !filter ? "all" : /^(?:paused|disabled)$/.test(filter) ? "paused" : "enabled";
}
