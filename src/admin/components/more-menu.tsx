import { EllipsisHorizontal } from "@medusajs/icons"
import { Button, DropdownMenu } from "@medusajs/ui"
import { useState } from "react"
import { useNavigate } from "react-router-dom"
import { TemplateDrawer, useImportFile } from "./import-automation"

/** The less used list actions: the workflow catalog, import and templates. */
export function MoreMenu() {
  const navigate = useNavigate()
  const importer = useImportFile()
  const [templates, setTemplates] = useState(false)

  return (
    <>
      {importer.input}
      <TemplateDrawer open={templates} onOpenChange={setTemplates} />
      <DropdownMenu>
        <DropdownMenu.Trigger asChild>
          <Button size="small" variant="secondary" isLoading={importer.isPending}>
            <EllipsisHorizontal /> More
          </Button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Content align="end">
          <DropdownMenu.Item onClick={() => navigate("/automations/catalog")}>Workflow catalog</DropdownMenu.Item>
          <DropdownMenu.Item onClick={() => navigate("/automations/nodes")}>Node guide</DropdownMenu.Item>
          <DropdownMenu.Item onClick={() => navigate("/automations/credentials")}>Credentials</DropdownMenu.Item>
          <DropdownMenu.Item onClick={() => setTemplates(true)}>Templates…</DropdownMenu.Item>
          <DropdownMenu.Item onClick={importer.pick}>Import from file…</DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu>
    </>
  )
}
