// A tariff configuration is not authority to use real wallet funds for a
// simulated token. Local fixtures must explicitly opt into disposable data.
export function isolatedElectricitySimulationAllowed(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.NODE_ENV !== "test" || env.OYI_ALLOW_ISOLATED_ELECTRICITY_SIMULATION !== "true") return false;
  try {
    const url = new URL(env.SUPABASE_URL || "");
    return url.protocol === "http:" &&
      ["127.0.0.1", "[::1]"].includes(url.hostname) &&
      !url.username && !url.password && !url.search && !url.hash && url.pathname === "/";
  } catch {
    return false;
  }
}
