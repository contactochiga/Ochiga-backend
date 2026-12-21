// A queue read, never an approval decision or an instruction to run a detector.
export function facilityAutomationApprovalsIntent(text: string): boolean {
  const normalized = text.toLowerCase().trim().replace(/[.!?]+$/, "").replace(/\s+/g, " ");
  // Generic approvals are not an automation synonym unless explicitly scoped to this facility.
  if (/^(?:show|list|check) (?:me )?(?:the )?pending approvals for (?:this|my) facility$/.test(normalized)) return true;
  return /^(?:(?:show|list|check) (?:me )?(?:the )?|(?:are there|do we have) any |how many |(?:what|which) are the )(?:pending (?:facility )?automation approvals|(?:facility )?automation approvals (?:are )?pending)(?: (?:for (?:this|my) (?:estate|facility)|in facility|are there))?$/.test(normalized);
}
