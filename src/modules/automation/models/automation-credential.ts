import { CREDENTIAL_TYPES } from "../../../credential-definitions"
import { model } from "@medusajs/framework/utils"

/**
 * A named secret that nodes can use (an API key, a login). `data` is the encrypted JSON of its
 * fields (see `src/credentials.ts`); it is never returned by the API.
 */
const AutomationCredential = model
  .define("automation_credential", {
    id: model.id({ prefix: "autocred" }).primaryKey(),
    name: model.text(),
    type: model.enum([...CREDENTIAL_TYPES]),
    description: model.text().nullable(),
    /** Host names the HTTP request node may send this credential to (`api.example.com`, `*.example.com`). Empty: any. */
    allowed_hosts: model.json().nullable(),
    /** `v1:<iv>:<tag>:<ciphertext>`, AES-256-GCM. */
    data: model.text(),
  })
  .indexes([{ on: ["name"], unique: true, where: "deleted_at IS NULL" }])

export default AutomationCredential
