import { emitEventNode } from "./builtin/emit-event"
import { httpRequestNode } from "./builtin/http-request"
import { ifNode } from "./builtin/if"
import { logNode } from "./builtin/log"
import { metadataNode } from "./builtin/metadata"
import { queryDataNode } from "./builtin/query-data"
import { runAutomationNode } from "./builtin/run-automation"
import { runWorkflowNode } from "./builtin/run-workflow"
import { setNode } from "./builtin/set"
import { stopNode } from "./builtin/stop"
import { switchNode } from "./builtin/switch"
import { triggerNode } from "./builtin/trigger"
import { waitNode } from "./builtin/wait"
import { registerNode } from "./registry"

registerNode(triggerNode)
registerNode(setNode)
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

export * from "./registry"
export * from "./outputs"
