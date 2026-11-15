import { aggregateNode, filterNode, limitNode, sortNode, splitOutNode } from "./builtin/data"
import { approvalNode } from "./builtin/approval"
import { emitEventNode } from "./builtin/emit-event"
import { httpRequestNode } from "./builtin/http-request"
import { ifNode } from "./builtin/if"
import { jsonNode } from "./builtin/json"
import { logNode } from "./builtin/log"
import { loopEndNode } from "./builtin/loop-end"
import { loopNode } from "./builtin/loop"
import { mergeNode } from "./builtin/merge"
import { metadataNode } from "./builtin/metadata"
import { queryDataNode } from "./builtin/query-data"
import { runAutomationNode } from "./builtin/run-automation"
import { runWorkflowNode } from "./builtin/run-workflow"
import { respondToWebhookNode } from "./builtin/respond-to-webhook"
import { sendEmailNode } from "./builtin/send-email"
import { setNode } from "./builtin/set"
import { stopNode } from "./builtin/stop"
import { switchNode } from "./builtin/switch"
import { triggerNode } from "./builtin/trigger"
import { waitNode } from "./builtin/wait"
import { registerNode } from "./registry"

registerNode(triggerNode)
registerNode(setNode)
registerNode(jsonNode)
registerNode(ifNode)
registerNode(httpRequestNode)
registerNode(runWorkflowNode)
registerNode(waitNode)
registerNode(logNode)
registerNode(switchNode)
registerNode(stopNode)
registerNode(queryDataNode)
registerNode(emitEventNode)
registerNode(metadataNode)
registerNode(runAutomationNode)
registerNode(filterNode)
registerNode(sortNode)
registerNode(limitNode)
registerNode(aggregateNode)
registerNode(splitOutNode)
registerNode(loopNode)
registerNode(loopEndNode)
registerNode(mergeNode)
registerNode(sendEmailNode)
registerNode(respondToWebhookNode)
registerNode(approvalNode)

export * from "./registry"
export * from "./outputs"
