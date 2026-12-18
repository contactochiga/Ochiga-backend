import type { Server, Socket } from "socket.io";
import { canonicalRole } from "../../core/foundation";
import { supabaseAdmin } from "../../supabase/supabaseClient";
import { logger } from "../../observability/logger";
import { pilotCommandLog, pilotStateLog } from "./internalCallTelemetry";
import { getCommunicationRtcConfig } from "../communications/communicationsRtcConfig";
import { getPilotDeadline, getPilotPair, InternalCallPilot, type PilotPair } from "./internalCallPilot";

const operator = (role: unknown) => ["estate_admin", "facility_manager"].includes(canonicalRole(String(role || "")));

// Recheck the current records, even if socket token hydration used cached
// claims. No account can register or accept based on a client surface hint.
async function qualified(pair: PilotPair) {
  const [home, users, estates, member] = await Promise.all([
    supabaseAdmin.from("homes").select("id").eq("id", pair.homeId).eq("estate_id", pair.estateId).maybeSingle(),
    supabaseAdmin.from("users").select("id,role,estate_id").in("id", [pair.facilityActorId, pair.residentActorId]).eq("estate_id", pair.estateId),
    supabaseAdmin.from("estate_memberships").select("user_id,role").eq("estate_id", pair.estateId).eq("status", "active").in("user_id", [pair.facilityActorId, pair.residentActorId]),
    supabaseAdmin.from("home_memberships").select("user_id,role").eq("home_id", pair.homeId).eq("status", "active").in("user_id", [pair.facilityActorId, pair.residentActorId]),
  ]);
  if (home.error || users.error || estates.error || member.error || !home.data?.id) return false;
  const active = member.data || [];
  return Boolean(
    users.data?.some(row => row.id === pair.facilityActorId && operator(row.role)) &&
    users.data.some(row => row.id === pair.residentActorId) &&
    estates.data?.some(row => row.user_id === pair.facilityActorId && operator(row.role)) &&
    estates.data.some(row => row.user_id === pair.residentActorId) &&
    active.some(row => row.user_id === pair.residentActorId && ["owner", "admin", "resident"].includes(row.role)) &&
    !active.some(row => row.user_id === pair.facilityActorId)
  );
}

export function createInternalCallSocketRegistrar(io: Server) {
  const pair = getPilotPair(process.env);
  const deadline = getPilotDeadline(process.env);
  const pilot = pair && deadline ? new InternalCallPilot({
    pair,
    deadline,
    eligible: qualified,
    // Reuse only ICE provisioning, never the outbound telephony runtime.
    iceConfig: getCommunicationRtcConfig,
    publish: (id, event, body) => {
      const state = pilotStateLog(event, body);
      if (state) logger.info("internal_call_pilot_state", state);
      io.sockets.sockets.get(id)?.emit(event, body);
    },
  }) : null;
  return (socket: Socket) => {
    const uid = String(socket.data.user?.id || "");
    const surface = pair && uid === pair.facilityActorId ? "facility" : pair && uid === pair.residentActorId ? "consumer" : null;
    attachInternalCallPilotSocket(socket, pilot, surface);
  };
}

export function attachInternalCallPilotSocket(socket: Socket, pilot: InternalCallPilot | null, surface: "facility" | "consumer" | null = null) {
    for (const event of ["register", "unregister", "start", "accept", "decline", "hangup", "signal"] as const) {
      socket.on(`internal-call:${event}`, (payload: unknown, ack?: (result: unknown) => void) => {
        if (typeof ack !== "function") return;
        if (!pilot) { ack({ ok: false, error: "not_available" }); return; }
        void pilot.dispatch(String(socket.data.user?.id || ""), socket.id, event, payload, () => socket.connected)
          .then(result => {
            const command = surface ? pilotCommandLog(event, surface, result) : null;
            if (command) logger.info("internal_call_pilot_command", command);
            ack(result);
          })
          .catch(() => {
            if (surface) {
              const command = pilotCommandLog(event, surface, { ok: false, error: "temporarily_unavailable" });
              if (command) logger.info("internal_call_pilot_command", command);
            }
            ack({ ok: false, error: "temporarily_unavailable" });
          });
      });
    }
    socket.on("disconnect", () => pilot?.disconnect(socket.id));
}
