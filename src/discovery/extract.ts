import fs from "node:fs"
import path from "node:path"
import type * as TS from "typescript"
import { JsonSchema, SchemaBuilder } from "./schema"

type TSModule = typeof TS

export type WorkflowManifestEntry = {
  id: string
  export_name: string
  /** `core`, `app` or the name of the package the workflow comes from. */
  source: string
  /** The folder the workflow lives in, for grouping (e.g. `customer`). */
  category: string | null
  summary: string | null
  description: string | null
  input: JsonSchema | null
  output: JsonSchema | null
  hooks: string[]
}

export type WorkflowManifest = {
  format: 1
  generated_at: string
  typescript: string
  /** What the manifest was built from, to tell when it is out of date. */
  fingerprint: string
  workflows: Record<string, WorkflowManifestEntry>
  definitions: Record<string, JsonSchema>
}

export type ExtractOptions = {
  projectRoot: string
  /** The TypeScript module to use. Defaults to the project's own. */
  ts?: TSModule
  /** Extra packages that export workflows, besides `@medusajs/core-flows`. */
  packages?: string[]
  /** Set to false to skip `src/workflows` of the application. */
  includeApp?: boolean
  /** Called for a package that had to be skipped, with the reason. */
  onWarning?: (message: string) => void
}

const CORE_PACKAGE = "@medusajs/core-flows"

export function loadTypeScript(projectRoot: string): TSModule | undefined {
  try {
    return require(require.resolve("typescript", { paths: [projectRoot] }))
  } catch {
    return undefined
  }
}

function packageInfo(name: string, projectRoot: string) {
  try {
    // `package.json` is often not in a package's `exports`, so find the
    // package from its main file instead
    const main = require.resolve(name, { paths: [projectRoot] })
    let dir = path.dirname(main)
    while (!fs.existsSync(path.join(dir, "package.json"))) {
      const parent = path.dirname(dir)
      if (parent === dir) {
        return undefined
      }
      dir = parent
    }
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"))
    const declared: string | undefined = pkg.types ?? pkg.typings
    const entry = declared
      ? path.join(dir, declared)
      : main.replace(/\.[cm]?js$/, ".d.ts")
    return fs.existsSync(entry) ? { dir, version: pkg.version as string, entry } : undefined
  } catch {
    return undefined
  }
}

function listWorkflowFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) {
    return []
  }
  const files: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name !== "__tests__" && entry.name !== "node_modules") {
        files.push(...listWorkflowFiles(full))
      }
    } else if (
      /\.(ts|tsx)$/.test(entry.name) &&
      !entry.name.endsWith(".d.ts") &&
      !/\.(spec|test)\./.test(entry.name)
    ) {
      files.push(full)
    }
  }
  return files
}

/** A cheap summary of the inputs, so a stale manifest can be noticed. */
export function manifestFingerprint(options: {
  projectRoot: string
  packages?: string[]
  includeApp?: boolean
}): string {
  const parts: string[] = []
  for (const name of [CORE_PACKAGE, ...(options.packages ?? [])]) {
    parts.push(`${name}@${packageInfo(name, options.projectRoot)?.version ?? "none"}`)
  }
  if (options.includeApp !== false) {
    const files = listWorkflowFiles(path.join(options.projectRoot, "src", "workflows"))
    const latest = files.reduce((max, file) => Math.max(max, fs.statSync(file).mtimeMs), 0)
    parts.push(`app:${files.length}:${Math.round(latest)}`)
  }
  return parts.join("|")
}

type Found = {
  exportName: string
  symbol: TS.Symbol
  declaration: TS.Node
  type: TS.Type
}

/** The exports of a module whose type is a Medusa workflow. */
function findWorkflowExports(
  ts: TSModule,
  checker: TS.TypeChecker,
  sourceFile: TS.SourceFile
): Found[] {
  const moduleSymbol = checker.getSymbolAtLocation(sourceFile)
  if (!moduleSymbol) {
    return []
  }
  const found: Found[] = []
  for (const exported of checker.getExportsOfModule(moduleSymbol)) {
    const symbol =
      exported.flags & ts.SymbolFlags.Alias
        ? checker.getAliasedSymbol(exported)
        : exported
    const declaration = symbol.valueDeclaration ?? symbol.declarations?.[0]
    if (!declaration) {
      continue
    }
    const type = checker.getTypeOfSymbolAtLocation(symbol, declaration)
    if (type.aliasSymbol?.name === "ReturnWorkflow") {
      found.push({ exportName: exported.name, symbol, declaration, type })
    }
  }
  return found
}

/**
 * `createWorkflow("id", ...)` or `createWorkflow({ name: "id" }, ...)`. The id
 * may also be a constant: the checker resolves it to its literal type.
 */
function idFromSource(
  ts: TSModule,
  checker: TS.TypeChecker,
  declaration: TS.Node
): string | undefined {
  if (!ts.isVariableDeclaration(declaration) || !declaration.initializer) {
    return undefined
  }
  let call: TS.Node = declaration.initializer
  while (ts.isParenthesizedExpression(call) || ts.isAsExpression(call)) {
    call = call.expression
  }
  if (!ts.isCallExpression(call)) {
    return undefined
  }

  const asString = (node: TS.Expression): string | undefined => {
    if (ts.isStringLiteralLike(node)) {
      return node.text
    }
    const type = checker.getTypeAtLocation(node)
    return type.flags & ts.TypeFlags.StringLiteral
      ? (type as TS.StringLiteralType).value
      : undefined
  }

  const [first] = call.arguments
  if (!first) {
    return undefined
  }
  if (ts.isObjectLiteralExpression(first)) {
    for (const property of first.properties) {
      if (ts.isPropertyAssignment(property) && property.name.getText() === "name") {
        return asString(property.initializer)
      }
    }
    return undefined
  }
  return asString(first)
}

/** Workflow ids by export name, read from the loaded package. */
function idsFromRuntime(
  name: string,
  projectRoot: string,
  warn?: (message: string) => void
): Map<string, string> {
  const ids = new Map<string, string>()
  try {
    const loaded = require(require.resolve(name, { paths: [projectRoot] }))
    for (const [exportName, value] of Object.entries(loaded)) {
      if (typeof value === "function" && typeof (value as any).getName === "function") {
        ids.set(exportName, (value as any).getName())
      }
    }
  } catch (error) {
    // the package cannot be loaded here; its workflows are skipped
    warn?.(
      `${name} could not be loaded, so its workflows are skipped: ${
        (error as Error).message.split("\n")[0]
      }`
    )
  }
  return ids
}

function categoryFor(file: string, root: string, fallback: string): string {
  const relative = path.relative(root, file).split(path.sep)
  const first = relative[0] === "dist" || relative[0] === "src" ? relative[1] : relative[0]
  return first && !first.includes(".") ? first : fallback
}

/**
 * Reads every workflow's input and output types from TypeScript, and the
 * description from its doc comment. Needs the `typescript` package.
 */
export function extractManifest(options: ExtractOptions): WorkflowManifest {
  const { projectRoot } = options
  const ts = options.ts ?? loadTypeScript(projectRoot)
  if (!ts) {
    throw new Error(
      "The typescript package is needed to discover workflow types; install it as a dev dependency"
    )
  }

  const workflows: Record<string, WorkflowManifestEntry> = {}
  let builder: SchemaBuilder | undefined
  const definitions: Record<string, JsonSchema> = {}

  const compilerOptions: TS.CompilerOptions = {
    moduleResolution: ts.ModuleResolutionKind.Node16,
    module: ts.ModuleKind.Node16,
    target: ts.ScriptTarget.ES2022,
    skipLibCheck: true,
    noEmit: true,
    strict: true,
    types: [],
  }

  const read = (
    program: TS.Program,
    sourceFile: TS.SourceFile,
    source: string,
    root: string,
    idFor: (found: Found) => string | undefined
  ) => {
    const checker = program.getTypeChecker()
    builder = new SchemaBuilder(ts, checker)

    for (const found of findWorkflowExports(ts, checker, sourceFile)) {
      const id = idFor(found)
      if (!id || workflows[id]) {
        continue
      }

      const [inputType, outputType, hooksType] = found.type.aliasTypeArguments ?? []
      const schemaOf = (type: TS.Type | undefined) => {
        if (!type) {
          return null
        }
        if (type.flags & (ts.TypeFlags.Void | ts.TypeFlags.Undefined | ts.TypeFlags.Never)) {
          return null
        }
        return builder!.build(type) ?? null
      }

      const doc = ts.displayPartsToString(found.symbol.getDocumentationComment(checker)).trim()
      const summaryTag = found.symbol
        .getJsDocTags(checker)
        .find((tag) => tag.name === "summary")
      const summary = summaryTag
        ? ts.displayPartsToString(summaryTag.text).trim()
        : null

      const hooks: string[] = []
      try {
        for (const hook of hooksType
          ? checker.getTypeArguments(hooksType as TS.TypeReference)
          : []) {
          const name = hook.aliasTypeArguments?.[0]
          if (name && name.flags & ts.TypeFlags.StringLiteral) {
            hooks.push((name as TS.StringLiteralType).value)
          }
        }
      } catch {
        // hooks are informational only
      }

      workflows[id] = {
        id,
        export_name: found.exportName,
        source,
        category: categoryFor(found.declaration.getSourceFile().fileName, root, source),
        summary,
        description: doc || null,
        input: schemaOf(inputType),
        output: schemaOf(outputType),
        hooks,
      }
    }
    Object.assign(definitions, builder.definitions)
  }

  // Packages that export workflows (core-flows and anything extra)
  for (const name of [CORE_PACKAGE, ...(options.packages ?? [])]) {
    const info = packageInfo(name, projectRoot)
    if (!info) {
      options.onWarning?.(`${name} is not installed or has no type declarations: skipped`)
      continue
    }
    const program = ts.createProgram([info.entry], compilerOptions)
    const sourceFile = program.getSourceFile(info.entry)
    if (!sourceFile) {
      continue
    }
    const ids = idsFromRuntime(name, projectRoot, options.onWarning)
    read(
      program,
      sourceFile,
      name === CORE_PACKAGE ? "core" : name,
      info.dir,
      (found) => ids.get(found.exportName)
    )
  }

  // Workflows written in the application
  if (options.includeApp !== false) {
    const files = listWorkflowFiles(path.join(projectRoot, "src", "workflows"))
    if (files.length) {
      const program = ts.createProgram(files, compilerOptions)
      for (const file of files) {
        const sourceFile = program.getSourceFile(file)
        if (sourceFile) {
          read(program, sourceFile, "app", path.join(projectRoot, "src", "workflows"), (found) =>
            idFromSource(ts, program.getTypeChecker(), found.declaration)
          )
        }
      }
    }
  }

  return {
    format: 1,
    generated_at: new Date().toISOString(),
    typescript: ts.version,
    fingerprint: manifestFingerprint(options),
    workflows,
    definitions,
  }
}
