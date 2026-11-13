import {
  IAuthModuleService,
  IUserModuleService,
  MedusaContainer,
} from "@medusajs/framework/types"
import {
  ContainerRegistrationKeys,
  Modules,
  generateJwtToken,
} from "@medusajs/framework/utils"

export const adminHeaders = {
  headers: { authorization: "" } as Record<string, string>,
}

/**
 * Creates an admin user and fills `adminHeaders` with a bearer token. The
 * auth identity has no password: the tests only authenticate with the token.
 */
export async function createAdminUser(container: MedusaContainer) {
  const email = "admin@medusa.js"
  const userModule: IUserModuleService = container.resolve(Modules.USER)
  const authModule: IAuthModuleService = container.resolve(Modules.AUTH)

  const user = await userModule.createUsers({
    first_name: "Admin",
    last_name: "User",
    email,
  })

  const authIdentity = await authModule.createAuthIdentities({
    provider_identities: [
      {
        provider: "emailpass",
        entity_id: email,
      },
    ],
    app_metadata: { user_id: user.id },
  })

  const { projectConfig } = container.resolve(
    ContainerRegistrationKeys.CONFIG_MODULE
  )
  const { jwtSecret, jwtOptions } = projectConfig.http

  const token = generateJwtToken(
    {
      actor_id: user.id,
      actor_type: "user",
      auth_identity_id: authIdentity.id,
      auth_provider: "emailpass",
      app_metadata: { user_id: user.id },
    },
    { secret: jwtSecret, expiresIn: "1d", jwtOptions }
  )

  adminHeaders.headers.authorization = `Bearer ${token}`
}
