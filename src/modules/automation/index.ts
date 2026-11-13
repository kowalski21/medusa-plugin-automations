import { Module } from "@medusajs/framework/utils"
import { AUTOMATION_MODULE } from "../../types"
import durableLoader from "./loaders/durable"
import AutomationModuleService from "./service"

export default Module(AUTOMATION_MODULE, {
  service: AutomationModuleService,
  loaders: [durableLoader],
})
