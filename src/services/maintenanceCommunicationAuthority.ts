/**
 * Policy for an exact maintenance conversation. Inputs are authoritative store
 * records; no HTTP/socket entry point should accept these objects from clients.
 * This is intentionally unmounted until the write paths can recheck the
 * assignment in the same transaction as thread creation and message delivery.
 */
type Scope = { requestId: string; estateId: string; homeId: string };
type Assignment = Scope & {
  assignmentId: string;
  residentId: string;
  technicianId: string;
  status: string;
};
type AcceptedAssignment = Scope & {
  assignmentId: string;
  technicianId: string;
  accepted: boolean;
};
type HomeSeat = {
  estateId: string; homeId: string; actorId: string; active: boolean; messagesAllowed: boolean;
};
type TechnicianSeat = {
  estateId: string; actorId: string; active: boolean; mayHandleJob: boolean;
};
type Participant = {
  actorId: string; peerId: string; surface: "consumer" | "facility"; canCommunicate: boolean;
};
type Operation = "start_chat" | "send" | "start_call" | "answer_call" | "return_call";
const activeStates = new Set(["accepted", "in_progress", "blocked", "overdue"]);
const sameScope = (a: Scope, b: Scope) =>
  Boolean(a.requestId && a.estateId && a.homeId) &&
  a.requestId === b.requestId && a.estateId === b.estateId && a.homeId === b.homeId;

export function authorizeMaintenanceCommunication(input: {
  scope: Scope;
  participant: Participant;
  assignment: Assignment | null;
  acceptance: AcceptedAssignment | null;
  resident: HomeSeat | null;
  technician: TechnicianSeat | null;
  operation: Operation;
  threadBinding?: (Scope & {
    assignmentId: string; residentId: string; technicianId: string; threadId: string;
  }) | null;
}) {
  const { scope, participant: p, assignment: a, acceptance, resident, technician, threadBinding } = input;
  if (!a || !acceptance || !resident || !technician || !sameScope(scope, a) ||
      !sameScope(scope, acceptance) || !a.assignmentId || !activeStates.has(a.status) ||
      acceptance.accepted !== true || acceptance.assignmentId !== a.assignmentId ||
      acceptance.technicianId !== a.technicianId || !a.residentId || !a.technicianId ||
      a.residentId === a.technicianId || p.canCommunicate !== true) return null;
  if (resident.actorId !== a.residentId || resident.estateId !== a.estateId ||
      resident.homeId !== a.homeId || resident.active !== true || resident.messagesAllowed !== true ||
      technician.actorId !== a.technicianId || technician.estateId !== a.estateId ||
      technician.active !== true || technician.mayHandleJob !== true) return null;
  const validPair = (p.surface === "consumer" && p.actorId === a.residentId && p.peerId === a.technicianId) ||
    (p.surface === "facility" && p.actorId === a.technicianId && p.peerId === a.residentId);
  if (!validPair) return null;
  if (input.operation !== "start_chat" || threadBinding) {
    if (!threadBinding?.threadId || !sameScope(scope, threadBinding) ||
        threadBinding.assignmentId !== a.assignmentId || threadBinding.residentId !== a.residentId ||
        threadBinding.technicianId !== a.technicianId) return null;
  }
  return { category: "maintenance" as const, ...scope, assignmentId: a.assignmentId,
    residentId: a.residentId, technicianId: a.technicianId, threadId: threadBinding?.threadId ?? null };
}
