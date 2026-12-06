import { supabaseAdmin } from "../supabase/supabaseClient";
export const SYSTEM_PREFERENCE_FIELDS = {
  temperature_unit: ["celsius", "fahrenheit"],
  measurement_units: ["metric", "imperial"],
  language: ["device", "en"],
  voice_enabled: [true, false],
  appearance: ["dark", "light", "system"],
} as const;
export const DEFAULT_SYSTEM_PREFERENCES = { temperature_unit: "celsius", measurement_units: "metric", language: "device", voice_enabled: true, appearance: "dark" };
export function parseSystemPreferencePatch(body: unknown): Record<string,string|boolean> | null {
  if (!body || typeof body !== "object" || Array.isArray(body) || !Object.keys(body).length) return null;
  const patch: Record<string,string|boolean> = {};
  for (const [key,value] of Object.entries(body)) {
    if (!Object.prototype.hasOwnProperty.call(SYSTEM_PREFERENCE_FIELDS,key)) return null;
    if (!(SYSTEM_PREFERENCE_FIELDS[key as keyof typeof SYSTEM_PREFERENCE_FIELDS] as readonly unknown[]).includes(value)) return null;
    patch[key] = value as string|boolean;
  }
  return patch;
}
export async function readSystemPreferences(actorId: string) {
  if (!actorId) throw Error("Authenticated actor required");
  const { data,error }=await supabaseAdmin.from("user_system_preferences").select("temperature_unit, measurement_units, language, voice_enabled, appearance").eq("user_id",actorId).maybeSingle();
  if(error)throw Error("System preferences unavailable");
  return data || {...DEFAULT_SYSTEM_PREFERENCES};
}
export async function writeSystemPreferences(actorId:string, body:unknown) {
  if (!actorId) throw Error("Authenticated actor required");
  const patch=parseSystemPreferencePatch(body);
  if(!patch)throw Error("Invalid preference patch");
  const {data,error}=await supabaseAdmin.rpc("patch_user_system_preferences",{p_user_id:actorId,p_patch:patch});
  if(error||!data)throw Error("System preferences could not be saved");
  return data;
}
