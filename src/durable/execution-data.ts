import type { MedusaContainer } from "@medusajs/framework/types"
import { decryptValues, encryptValues } from "../credentials"

// Use the application's configured JWT secret as the same fallback credentials use.
function environment(container: MedusaContainer): NodeJS.ProcessEnv {
  if (process.env.AUTOMATIONS_ENCRYPTION_KEY || process.env.JWT_SECRET) return process.env
  const config = container.resolve("configModule") as any
  return { ...process.env, JWT_SECRET: config.projectConfig.http.jwtSecret }
}

/** Execution checkpoints are complete and encrypted; display logs are deliberately lossy. */
export function seal(container: MedusaContainer, value: unknown): string {
  return encryptValues({ payload: JSON.stringify(value) }, environment(container))
}

export function unseal<T>(container: MedusaContainer, value: string): T {
  return JSON.parse(decryptValues(value, environment(container)).payload) as T
}
