#!/usr/bin/env node
// medusa-automations discover [--out <file>] [--package <name>]...
// Writes the workflow manifest (ids, input and output schemas) that the
// automations plugin serves to its editor. Run it from the Medusa app, for
// example in the build step, when `typescript` is not installed in production.
const path = require("node:path")
const fs = require("node:fs")

const [command, ...rest] = process.argv.slice(2)
if (command !== "discover") {
  console.error("Usage: medusa-automations discover [--out <file>] [--package <name>]...")
  process.exit(1)
}

const packages = []
let out
for (let i = 0; i < rest.length; i++) {
  if (rest[i] === "--out") out = rest[++i]
  else if (rest[i] === "--package") packages.push(rest[++i])
}

const { extractManifest } = require("../.medusa/server/src/discovery/extract")
const { defaultManifestPath } = require("../.medusa/server/src/discovery/catalog")

const projectRoot = process.cwd()
const file = path.resolve(out ?? defaultManifestPath(projectRoot))
const started = Date.now()
const manifest = extractManifest({
  projectRoot,
  packages,
  onWarning: (message) => console.warn(`warning: ${message}`),
})
fs.mkdirSync(path.dirname(file), { recursive: true })
fs.writeFileSync(file, JSON.stringify(manifest))
if (Object.keys(manifest.workflows).length === 0) {
  console.warn("warning: no workflows found; the catalog will list workflows without input types")
}
console.log(
  `Found ${Object.keys(manifest.workflows).length} workflows in ${Date.now() - started} ms -> ${file}`
)
