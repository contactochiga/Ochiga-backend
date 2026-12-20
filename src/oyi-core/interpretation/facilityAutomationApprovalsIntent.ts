// A queue read, never an approval decision or an instruction to run a detector.
export function facilityAutomationApprovalsIntent(text: string): boolean {
  const normalized = text.toLowerCase().trim().replace(/[.!?]+$/, "").replace(/\s+/g, " ");
  return /^(?:(?:show|list|check) (?:me )?(?:the )?|(?:are there|do we have) any |how many |(?:what|which) are the )(?:pending (?:facility )?automation approvals|(?:facility )?automation approvals pending)(?: (?:for (?:this|my) estate|in facility|are there))?$/.test(normalized);
}
