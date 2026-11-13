import { defineConfig } from "@medusajs/framework/utils"

/**
 * Configuration used only by the integration tests: it boots this plugin
 * directory as a Medusa application with the Redis event bus and workflow
 * engine, loading the module directly from source.
 */
const redisUrl = process.env.REDIS_URL

export default defineConfig({
  admin: { disable: true },
  projectConfig: {
    databaseUrl: process.env.DATABASE_URL,
    http: {
      jwtSecret: "supersecret",
      cookieSecret: "supersecret",
      storeCors: "*",
      adminCors: "*",
      authCors: "*",
    },
  },
  modules: [
    { resolve: "./src/modules/automation" },
    ...(redisUrl
      ? [
          {
            resolve: "@medusajs/medusa/event-bus-redis",
            options: { redisUrl },
          },
          {
            resolve: "@medusajs/medusa/workflow-engine-redis",
            options: { redis: { redisUrl } },
          },
        ]
      : []),
  ],
})
