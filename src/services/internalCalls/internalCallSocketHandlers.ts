import type { Server, Socket } from "socket.io";
import { getCommunicationRtcConfig } from "../communications/communicationsRtcConfig";
import { getPilotDeadline, getPilotPair, InternalCallPilot } from "./internalCallPilot";
import { persistInternalCallHistory, qualifiesInternalCallPair, resolveExistingInternalCallThread, verifyInternalCallThread } from "./internalCallAuthority";

export function createInternalCallSocketRegistrar(io: Server) {
  const pair = getPilotPair(process.env);
  const deadline = getPilotDeadline(process.env);
  const pilot = pair && deadline ? new InternalCallPilot({
    pair,
    deadline,
    eligible: qualifiesInternalCallPair,
    verifyThread: verifyInternalCallThread,
    resolveThread: resolveExistingInternalCallThread,
    persistHistory: persistInternalCallHistory,
    // Reuse only ICE provisioning, never the outbound telephony runtime.
    iceConfig: getCommunicationRtcConfig,
    publish: (id, event, body) => io.sockets.sockets.get(id)?.emit(event, body),
  }) : null;
  return (socket: Socket) => attachInternalCallPilotSocket(socket, pilot);
}

export function attachInternalCallPilotSocket(socket: Socket, pilot: InternalCallPilot | null) {
    for (const event of ["register", "unregister", "start", "accept", "decline", "hangup", "signal"] as const) {
      socket.on(`internal-call:${event}`, (payload: unknown, ack?: (result: unknown) => void) => {
        if (typeof ack !== "function") return;
        if (!pilot) { ack({ ok: false, error: "not_available" }); return; }
        void pilot.dispatch(String(socket.data.user?.id || ""), socket.id, event, payload, () => socket.connected)
          .then(result => ack(result))
          .catch(() => ack({ ok: false, error: "temporarily_unavailable" }));
      });
    }
    socket.on("disconnect", () => pilot?.disconnect(socket.id));
}
