import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto"
import { MedusaError } from "@medusajs/framework/utils"
import type { NodeDefinition } from "../registry"
import { isObject } from "./list-helpers"

type CryptoParameters = {
  operation?: string
  value?: unknown
  algorithm?: string
  secret?: string
  signature?: string
  encoding?: string
  length?: number
  as?: string
}

const OPERATIONS = ["hash", "hmac", "verify_hmac", "uuid", "random", "base64_encode", "base64_decode"]
const ALGORITHMS = ["sha256", "sha512", "sha1", "md5"]
const ENCODINGS = ["hex", "base64"]
const MAX_RANDOM = 1024

const fail = (message: string): never => {
  throw new MedusaError(MedusaError.Types.INVALID_DATA, `crypto: ${message}`)
}

/** Text is used as is; anything else is turned into JSON first. */
const bytesOf = (value: unknown): string => {
  if (typeof value === "string") return value
  if (value === undefined) return fail("value is needed")
  return JSON.stringify(value)
}

export const cryptoNode: NodeDefinition<CryptoParameters> = {
  type: "crypto",
  label: "Crypto",
  description:
    "Hashes text, signs it with a secret (HMAC), checks a webhook signature, makes a UUID or random token, or converts to and from base64. Put secrets in credentials and read them with $credentials.",
  parameters: {
    type: "object",
    required: ["operation"],
    properties: {
      operation: { enum: OPERATIONS, description: "hash, hmac, verify_hmac (checks `signature`), uuid, random, base64_encode or base64_decode." },
      value: { description: "The text to work on, such as ={{ $json.body }}. Objects are turned into JSON. Empty uses the input." },
      algorithm: { enum: ALGORITHMS, description: "hash / hmac / verify_hmac: sha256 (default), sha512, sha1 or md5. md5 and sha1 are for checksums and old signatures, not for security." },
      secret: { type: "string", description: "hmac / verify_hmac: the key, such as ={{ $credentials.Shop.secret }}." },
      signature: { type: "string", description: "verify_hmac: the signature that came with the request. A prefix such as sha256= is ignored." },
      encoding: { enum: ENCODINGS, description: "Output of hash, hmac and random, and the encoding verify_hmac expects: hex (default) or base64." },
      length: { type: "number", description: `random: how many random bytes (1-${MAX_RANDOM}, default 32). The token is twice as long in hex.` },
      as: { type: "string", description: "Put the result in this field of the input object (kept alongside the rest) instead of returning it alone." },
    },
  },
  check: ({ operation, algorithm, secret, signature, encoding, length }) => {
    const problems: string[] = []
    const typed = (value: unknown): value is string => typeof value === "string" && !value.startsWith("=")
    if (typed(operation) && !OPERATIONS.includes(operation)) problems.push(`parameters.operation: use one of ${OPERATIONS.join(", ")}`)
    if (typed(algorithm) && !ALGORITHMS.includes(algorithm)) problems.push(`parameters.algorithm: use one of ${ALGORITHMS.join(", ")}`)
    if (typed(encoding) && !ENCODINGS.includes(encoding)) problems.push(`parameters.encoding: use hex or base64`)
    if ((operation === "hmac" || operation === "verify_hmac") && !secret) problems.push("parameters.secret: the key is needed")
    if (operation === "verify_hmac" && !signature) problems.push("parameters.signature: the signature to check is needed")
    if (typeof length === "number" && (!Number.isInteger(length) || length < 1 || length > MAX_RANDOM)) problems.push(`parameters.length: use a whole number from 1 to ${MAX_RANDOM}`)
    return problems
  },
  execute: ({ parameters, input }) => {
    const algorithm = parameters.algorithm ?? "sha256"
    const encoding = (parameters.encoding ?? "hex") as "hex" | "base64"
    if (!ALGORITHMS.includes(algorithm)) fail(`algorithm must be one of ${ALGORITHMS.join(", ")}`)
    if (!ENCODINGS.includes(encoding)) fail("encoding must be hex or base64")
    const value = parameters.value === undefined || parameters.value === null || parameters.value === "" ? input : parameters.value
    let result: unknown

    switch (parameters.operation) {
      case "hash":
        result = createHash(algorithm).update(bytesOf(value)).digest(encoding)
        break
      case "hmac":
        if (!parameters.secret) return fail("secret is needed")
        result = createHmac(algorithm, parameters.secret).update(bytesOf(value)).digest(encoding)
        break
      case "verify_hmac": {
        if (!parameters.secret || !parameters.signature) return fail("secret and signature are needed")
        const expected = createHmac(algorithm, parameters.secret).update(bytesOf(value)).digest()
        const given = Buffer.from(String(parameters.signature).replace(/^[a-z0-9]+=/i, "").trim(), encoding)
        result = given.length === expected.length && timingSafeEqual(given, expected)
        break
      }
      case "uuid":
        result = randomUUID()
        break
      case "random": {
        const length = parameters.length ?? 32
        if (!Number.isInteger(length) || length < 1 || length > MAX_RANDOM) return fail(`length must be a whole number from 1 to ${MAX_RANDOM}`)
        result = randomBytes(length).toString(encoding)
        break
      }
      case "base64_encode":
        result = Buffer.from(bytesOf(value), "utf8").toString("base64")
        break
      case "base64_decode":
        result = Buffer.from(bytesOf(value), "base64").toString("utf8")
        break
      default:
        return fail(`operation must be one of ${OPERATIONS.join(", ")}`)
    }

    return { output: parameters.as && isObject(input) ? { ...input, [parameters.as]: result } : result }
  },
}
