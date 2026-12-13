import { pdfGeneratorNode } from "./builtin/pdf-generator"
import { summarizeNode, validateDataNode, renameFieldsNode, aggregateNode, compareDatasetsNode, filterNode, limitNode, removeDuplicatesNode, sortNode, splitOutNode } from "./builtin/data"
import { cryptoNode } from "./builtin/crypto"
import { extractFromFileNode } from "./builtin/extract-from-file"
import { compressionNode } from "./builtin/compression"
import { csvNode } from "./builtin/csv"
import { codeNode } from "./builtin/code"
import { dateTimeNode } from "./builtin/date-time"
import { noOpNode } from "./builtin/no-op"
import { postgresQueryNode } from "./builtin/postgres-query"
import { postgresBackupNode } from "./builtin/postgres-backup"
import { convertToFileNode } from "./builtin/convert-to-file"
import { fileUploadNode } from "./builtin/file-upload"
import { uploadedCsvNode, uploadedFileNode, uploadedFilesNode, uploadedPdfNode } from "./builtin/uploaded-file"
import { s3UploadNode } from "./builtin/s3-upload"
import { approvalNode } from "./builtin/approval"
import { emitEventNode } from "./builtin/emit-event"
import { httpRequestNode } from "./builtin/http-request"
import { inventoryCsvSource, inventoryDeltaLimit, inventoryErpSource, inventoryQuantityLimit, inventoryRowCountSanity, inventorySyncNode, inventoryWarehouseMapping } from "./builtin/inventory-sync"
import { priceBounds, priceDeltaLimit, priceMapping, priceSyncNode } from "./builtin/price-sync"
import { productImportNode, productMapping, productSkuPattern } from "./builtin/product-import"
import { catalogCsvFormat, catalogExportNode, catalogFileDestination, catalogHttpDestination, catalogJsonFormat, catalogS3Destination } from "./builtin/catalog-export"
import { sftpSource } from "./builtin/sftp-source"
import { catalogSftpDestination } from "./builtin/sftp-destination"
import { orderExportNode } from "./builtin/order-export"
import { aiAgentNode, anthropicModel } from "./builtin/ai-agent"
import { openAiModel } from "./builtin/openai-model"
import { agentApplyActions } from "./builtin/ai-agent-actions"
import { agentHttpTool, agentQueryTool, agentWorkflowTool } from "./builtin/ai-agent-tools"
import { customerLookupNode, orderLookupNode } from "./builtin/lookup"
import { ifNode } from "./builtin/if"
import { jsonNode } from "./builtin/json"
import { logNode } from "./builtin/log"
import { loopEndNode } from "./builtin/loop-end"
import { loopNode } from "./builtin/loop"
import { mergeNode } from "./builtin/merge"
import { metadataNode } from "./builtin/metadata"
import { queryDataNode } from "./builtin/query-data"
import { returnDataNode } from "./builtin/return-data"
import { runAutomationNode } from "./builtin/run-automation"
import { runWorkflowNode } from "./builtin/run-workflow"
import { respondToWebhookNode } from "./builtin/respond-to-webhook"
import { sendNotificationNode } from "./builtin/send-notification"
import { sendEmailNode } from "./builtin/send-email"
import { sendSmsNode } from "./builtin/send-sms"
import { showNotificationNode } from "./builtin/show-notification"
import { setNode } from "./builtin/set"
import { stopNode } from "./builtin/stop"
import { switchNode } from "./builtin/switch"
import { triggerNode } from "./builtin/trigger"
import { runOnce, rateLimit, persistentStorage, debounce, waitForEvent } from "./builtin/state"
import { waitNode } from "./builtin/wait"
import { registerNode } from "./registry"

registerNode(triggerNode)
registerNode(setNode)
registerNode(jsonNode)
registerNode(ifNode)
registerNode(httpRequestNode)
registerNode(runWorkflowNode)
registerNode(waitNode)
registerNode(runOnce)
registerNode(rateLimit)
registerNode(persistentStorage)
registerNode(debounce)
registerNode(waitForEvent)
registerNode(logNode)
registerNode(switchNode)
registerNode(stopNode)
registerNode(queryDataNode)
registerNode(orderLookupNode)
registerNode(customerLookupNode)
registerNode(inventorySyncNode)
registerNode(inventoryCsvSource)
registerNode(inventoryErpSource)
registerNode(inventoryWarehouseMapping)
registerNode(inventoryQuantityLimit)
registerNode(inventoryRowCountSanity)
registerNode(inventoryDeltaLimit)
registerNode(priceSyncNode)
registerNode(priceMapping)
registerNode(priceDeltaLimit)
registerNode(priceBounds)
registerNode(productImportNode)
registerNode(productMapping)
registerNode(productSkuPattern)
registerNode(catalogExportNode)
registerNode(orderExportNode)
registerNode(catalogCsvFormat)
registerNode(catalogJsonFormat)
registerNode(catalogFileDestination)
registerNode(catalogS3Destination)
registerNode(catalogHttpDestination)
registerNode(catalogSftpDestination)
registerNode(sftpSource)
registerNode(aiAgentNode)
registerNode(anthropicModel)
registerNode(openAiModel)
registerNode(agentQueryTool)
registerNode(agentHttpTool)
registerNode(agentWorkflowTool)
registerNode(agentApplyActions)
registerNode(emitEventNode)
registerNode(metadataNode)
registerNode(runAutomationNode)
registerNode(returnDataNode)
registerNode(filterNode)
registerNode(sortNode)
registerNode(limitNode)
registerNode(aggregateNode)
registerNode(summarizeNode)
registerNode(validateDataNode)
registerNode(renameFieldsNode)
registerNode(splitOutNode)
registerNode(loopNode)
registerNode(loopEndNode)
registerNode(mergeNode)
registerNode(sendNotificationNode)
registerNode(sendEmailNode)
registerNode(sendSmsNode)
registerNode(showNotificationNode)
registerNode(respondToWebhookNode)
registerNode(approvalNode)
registerNode(dateTimeNode)
registerNode(cryptoNode)
registerNode(csvNode)
registerNode(compressionNode)
registerNode(extractFromFileNode)
registerNode(codeNode)
registerNode(postgresQueryNode)
registerNode(postgresBackupNode)
registerNode(fileUploadNode)
registerNode(convertToFileNode)
registerNode(pdfGeneratorNode)
registerNode(uploadedFileNode)
registerNode(uploadedFilesNode)
registerNode(uploadedPdfNode)
registerNode(uploadedCsvNode)
registerNode(s3UploadNode)
registerNode(removeDuplicatesNode)
registerNode(compareDatasetsNode)
registerNode(noOpNode)

export * from "./registry"
export * from "./outputs"
export { registerWorkflowPreset, type WorkflowPreset } from "../discovery/workflow-presets"
