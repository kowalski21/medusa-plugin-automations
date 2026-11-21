import ivm from "isolated-vm"
import type { NodeDefinition } from "../registry"

type CodeParameters = {
  mode?: "run_once" | "run_each"
  code?: string
}

const MAX_CODE_LENGTH = 100_000
const MAX_INPUT_BYTES = 1_000_000
const MAX_OUTPUT_BYTES = 1_000_000
const MAX_ITEMS = 1_000
const TIMEOUT_MS = 1_000

function jsonBytes(value: unknown): number {
  const text = JSON.stringify(value)
  if (text === undefined) throw new Error("The value is not JSON-serialisable")
  return Buffer.byteLength(text, "utf8")
}

async function evaluate(code: string, input: unknown, items: unknown[]) {
  const isolate = new ivm.Isolate({ memoryLimit: 32 })
  try {
    const context = await isolate.createContext()
    const script = `return ((input, items) => {\n${code}\n})($0, $1)`
    return await context.evalClosure(script, [input, items], {
      arguments: { copy: true },
      result: { copy: true },
      timeout: TIMEOUT_MS,
    })
  } finally {
    isolate.dispose()
  }
}

export const codeNode: NodeDefinition<CodeParameters> = {
  type: "code",
  label: "Code",
  description: "Run JavaScript in an isolated runtime to transform input data.",
  parameters: {
    type: "object",
    required: ["code"],
    properties: {
      mode: {
        type: "string",
        enum: ["run_once", "run_each"],
        description: "Run once with all items, or once for each input item.",
      },
      code: {
        type: "string",
        description: "JavaScript body. Use input and items, then return JSON-serialisable data.",
      },
    },
  },
  deferred: ["code"],
  check: ({ code }) => {
    if (typeof code !== "string" || !code.trim()) return ["parameters.code is required"]
    if (code.length > MAX_CODE_LENGTH) return [`parameters.code must be at most ${MAX_CODE_LENGTH} characters`]
    return []
  },
  execute: async ({ parameters, input }) => {
    const code = parameters.code
    if (typeof code !== "string" || !code.trim()) throw new Error("Code is required")
    if (code.length > MAX_CODE_LENGTH) throw new Error(`Code must be at most ${MAX_CODE_LENGTH} characters`)

    const items = Array.isArray(input) ? input : [input]
    if (items.length > MAX_ITEMS) throw new Error(`Code node input exceeds ${MAX_ITEMS} items`)
    if (jsonBytes(input) > MAX_INPUT_BYTES) throw new Error("Code node input exceeds 1 MB")

    let output: unknown
    if (parameters.mode === "run_each") {
      output = []
      for (const item of items) {
        ;(output as unknown[]).push(await evaluate(code, item, items))
      }
    } else {
      output = await evaluate(code, input, items)
    }

    if (output === undefined) throw new Error("Code must return a value")
    if (jsonBytes(output) > MAX_OUTPUT_BYTES) throw new Error("Code node output exceeds 1 MB")
    return { output }
  },
}
