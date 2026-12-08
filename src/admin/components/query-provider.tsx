import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { ComponentType } from "react"

const queryClient = new QueryClient()

/** Give plugin-owned admin routes a query context when the host does not provide one. */
export function withAutomationQueryClient<Props extends object>(
  Page: ComponentType<Props>
) {
  function PageWithQueryClient(props: Props) {
    return (
      <QueryClientProvider client={queryClient}>
        <Page {...props} />
      </QueryClientProvider>
    )
  }

  PageWithQueryClient.displayName = `withAutomationQueryClient(${Page.displayName ?? Page.name ?? "Page"})`
  return PageWithQueryClient
}
