# Commerce automations you can build today

What the plugin's current nodes can do for a store, grouped by area. Each idea names the nodes it would use. Ideas marked **needs** use a node or trigger we do not have yet.

The built-in templates already cover: supplier price and stock feeds, new-product review, order export to finance, marketplace product feeds, VIP welcome, feedback requests, AI review of high-value orders, a morning store digest, low-stock alerts, customer tagging, order messages, PostgreSQL backups (file storage and S3), and a stock CSV upload. The ideas below are in addition to those.

## Orders

1. **Fraud and risk triage.** On `order.placed`, check for a high total, a first-time customer, a shipping address that differs from billing, or many orders in an hour. Tag the order, alert staff, or send it to human approval. Nodes: Find Orders, If / Switch, Human approval, Get / set metadata.
2. **Stuck-order sweeper.** Every hour, find orders paid but not fulfilled for more than 48 hours and alert operations with the list. Nodes: Find Orders, Date & Time, Send email.
3. **Late-shipment apology.** When an order passes its promised date, email the customer and flag the order. Nodes: schedule trigger, Find Orders, Send email.
4. **Back-in-stock for backordered orders.** When stock arrives (an inventory event), find the orders waiting on it and notify the customers. Nodes: event trigger, Find Orders, Send email.
5. **Return window reminder.** An email N days after delivery, with a link to start a return. Nodes: event trigger, Wait (durable), Send email.

## Customers

6. **Win-back campaign.** Monthly, find customers with no order in 90 days and tag them, then email them or send the list out. Nodes: Find Customers, Filter, Get / set metadata, Send email.
7. **Birthday and anniversary offers.** A daily schedule, a query on customer metadata, then an email. Nodes: schedule trigger, Find Customers, Send email.
8. **Abandoned-cart nudge.** On `cart.updated`, wait, check whether the cart was completed, then email. Needs durable mode for the Wait. Nodes: event trigger, Wait, Query data, If, Send email.
9. **Customer data export on request.** A webhook takes the email address, a query gathers the customer's data, Convert to File makes a CSV or PDF, and it is emailed or stored in S3. Nodes: webhook trigger, Find Customers, Find Orders, Convert to File, S3 storage, Send email.
10. **Duplicate-customer finder.** Weekly, compare customers by email or name and report likely duplicates to a person. Nodes: Find Customers, Compare datasets, Remove duplicates, Send email.

## Catalog and pricing

11. **Weekly catalog health check.** Find products with no image, no description, a zero price or a missing SKU, and email a report as an Excel file. Nodes: Query data, Filter, Convert to File, Send email.
12. **Competitor price watch.** Read a competitor feed over HTTP, compare it with your prices, and propose changes through approval before Price Sync applies them. Nodes: HTTP request, Compare datasets, Human approval, Price Sync.
13. **Margin guard.** Nightly, flag variants whose price minus cost falls below a threshold. Nodes: Query data, Filter, Send email.
14. **Scheduled sales.** On a start date, change prices or discounts, and revert on the end date. Nodes: schedule trigger, Price Sync, Wait (durable).
15. **Bulk catalog update from a file.** Upload a CSV or Excel file, then Product Import with review. Nodes: Uploaded CSV or Excel, Product Import, Human approval.
16. **AI product copy.** The AI Agent drafts descriptions for products that lack them, and a person approves them before they are applied. Nodes: Query data, AI Agent, Human approval, Apply Agent Actions.

## Inventory and fulfilment

17. **Reorder purchase orders.** Group a low-stock query by supplier, then email each supplier a PDF or Excel order. Nodes: Query data, Aggregate, Convert to File, Send email.
18. **Dead-stock report.** Items with no sales in 180 days, sent to finance. Nodes: Query data, Filter, Convert to File, Send email.
19. **Warehouse reconciliation.** Compare the ERP's counts with Medusa's and report the differences before applying changes. Nodes: SFTP Source or HTTP request, Compare datasets, Inventory Sync.
20. **Inbound shipment receiving.** Upload a packing-list CSV or PDF, check it against open purchase orders, and update stock. Nodes: Uploaded CSV or Uploaded PDF, Compare datasets, Inventory Sync.

## Finance and reporting

21. **Daily or weekly sales report.** Query totals, group by channel or product, make an Excel file, then email it or store it in S3. Needs the **Summarize** node for group-by sums and averages. Nodes: Order Export, Aggregate, Convert to File, S3 storage, Send email.
22. **Refund monitor.** Alert when refunds spike or one customer refunds repeatedly. Nodes: Find Orders, Aggregate, If, Send email.
23. **Tax or accounting export.** Monthly orders and refunds as CSV to SFTP or S3, in the format the accountant expects. Nodes: Order Export, SFTP Destination or S3 Destination.
24. **Invoice archive.** Store each order's invoice as a PDF in S3 under a unique key. Nodes: event trigger, HTTP request, S3 storage.

## Operations and AI

25. **Support triage agent.** An agent with Query tools reads an order and customer and drafts a reply. A person approves it before it is sent. Nodes: AI Agent, Query Data Tool, Human approval, Send email.
26. **Order Q&A over a webhook.** A webhook receives a question, the agent answers using the read tools, and the answer goes back with Respond to webhook. A Slack node would make this tidier. Nodes: webhook trigger, AI Agent, Query Data Tool, Respond to webhook.
27. **Nightly store health.** HTTP checks on the storefront and payment provider, plus a PostgreSQL backup, with an alert on failure. Nodes: schedule trigger, HTTP request, PostgreSQL backup, Send email.
28. **Anomaly narrator.** Compare today's sales and orders with the same weekday last month, and have the AI explain the difference. Nodes: Order Export, Aggregate, AI Agent, Send email.

## Where the current nodes fall short

- **Messaging:** there are no Slack, Telegram or WhatsApp nodes, so alerts go through email or generic HTTP.
- **Aggregation:** group-by sums and averages need the Summarize node.
- **Inbound email or forms:** there is no email trigger and no public form or upload URL.
- **Payments and shipping:** no Stripe or carrier nodes, only generic HTTP.
- **Agent tools:** an agent can read data and propose Medusa workflows, but cannot yet run another automation as a tool.

## Suggested first three

These use only nodes that already exist and cover the most common needs:

1. **Fraud and risk triage** (#1)
2. **Weekly catalog health check** (#11)
3. **Daily or weekly sales report** (#21), once Summarize exists, or with Aggregate for simple totals
