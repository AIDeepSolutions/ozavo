import { z } from "zod";

/** Permissão exclusiva do simulador, calculada no servidor. A demo nunca lê custos. */
export function salesSimulatorAccess(organizationId: string, platform: boolean): "demo" | "platform" | null {
  const demo = z.uuid().safeParse(process.env.SALES_SIMULATOR_DEMO_ORGANIZATION_ID ?? "");
  if (demo.success && demo.data.toLowerCase() === organizationId.toLowerCase()) return "demo";
  return platform ? "platform" : null;
}
