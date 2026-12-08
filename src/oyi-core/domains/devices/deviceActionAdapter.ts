import { commandOutcomeTruth } from "../../presentation/commandOutcomeTruth";
import type { AuthUser } from "../../../middleware/auth";
import { executeDeviceCommandForActor } from "../../../controllers/deviceCommandController";
import type { OyiAction } from "../../contracts/action";
import type { OyiDomainActionAdapter, DomainActionAdapterExecution } from "../../actions/ActionService";

function requestedBoolean(value: unknown) {
  if (typeof value === "boolean") return value;
  const text = String(value ?? "").toLowerCase();
  if (["on", "true", "1"].includes(text)) return true;
  if (["off", "false", "0"].includes(text)) return false;
  return null;
}

export class DeviceConversationActionAdapter implements OyiDomainActionAdapter {
  readonly domain = "devices";

  constructor(private readonly actor: AuthUser, private readonly scope?: { estateId?: string | null; homeId?: string | null; roomId?: string | null }) {}

  async execute(action: OyiAction): Promise<DomainActionAdapterExecution> {
    if (!/^device\.power\.|devices\.(power|channel)\.control|turn_/.test(action.requested_operation)) {
      return {
        status: "failed",
        safe_error: { code: "unsupported_device_action", message: "Only device power/channel control is supported by this adapter." },
      };
    }
    const desired = requestedBoolean(action.requested_state);
    if (desired == null) {
      return {
        status: "failed",
        safe_error: { code: "missing_requested_state", message: "The requested device state is not clear." },
      };
    }
    const command = action.target.channel_code
      ? { [action.target.channel_code]: desired }
      : { switch: desired };
    const result: any = await executeDeviceCommandForActor({
      actor: this.actor,
      deviceId: action.target.canonical_id,
      command,
      source: "app",
      scope: this.scope,
      commandExecutionId: action.action_id,
    });
    const outcome = commandOutcomeTruth(result || {});
    const reference = { execution_id: result?.command_execution_id || action.action_id };
    const base = { executor_reference: reference, result };
    if (outcome === "state_confirmed") return { ...base, status: "confirmed", acceptance_confirmed: true };
    if (outcome === "failed" || outcome === "contradicted" || outcome === "cancelled") return { ...base, status: result?.provider_status === "rejected" || result?.final_status === "provider_rejected" ? "provider_rejected" : "failed" };
    if (outcome === "timed_out") return { ...base, status: "timed_out" };
    if (outcome === "accepted") return { ...base, status: "unobservable", acceptance_confirmed: true };
    return { ...base, status: "unobservable", acceptance_confirmed: false };
  }

  async verify(_action: OyiAction, execution: DomainActionAdapterExecution): Promise<DomainActionAdapterExecution> {
    if (execution.status === "confirmed" || execution.status === "unobservable" || execution.status === "failed" || execution.status === "provider_rejected") return execution;
    return { ...execution, status: "unobservable" };
  }
}
