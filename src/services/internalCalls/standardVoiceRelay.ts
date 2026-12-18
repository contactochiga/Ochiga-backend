import type { CommunicationRtcConfig } from "../communications/communicationContracts";

// The native client requires a private TURN relay. Do not change the shared
// RTC default used by other features or pretend that STUN can relay audio.
export function requireStandardVoiceRelay(config: CommunicationRtcConfig): CommunicationRtcConfig {
  const iceServers = config.iceServers.flatMap(server => {
    if (typeof server.username !== "string" || !server.username.trim() ||
        typeof server.credential !== "string" || !server.credential.trim()) return [];
    const urls = (Array.isArray(server.urls) ? server.urls : [server.urls])
      .filter(url => typeof url === "string" && /^turns?:[^\s]+$/i.test(url));
    return urls.length ? [{ urls, username: server.username, credential: server.credential }] : [];
  });
  if (!iceServers.length) throw new Error("standard_voice_relay_unavailable");
  return { iceServers, iceTransportPolicy: "relay" };
}
