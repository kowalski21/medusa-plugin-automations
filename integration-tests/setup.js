const path = require("path")

// the test runner reads the database settings from the environment
process.env.NODE_ENV ??= "test"
process.env.MEDUSA_FF_MEDUSA_V2 = "true"
// the test runner only turns SSL off for hosts named "localhost"
process.env.DB_HOST ??= "localhost"
process.env.DB_PORT ??= "54329"
process.env.DB_USERNAME ??= "postgres"
process.env.DB_PASSWORD ??= "postgres"
process.env.REDIS_URL ??= "redis://127.0.0.1:6391"
process.chdir(path.resolve(__dirname, ".."))
