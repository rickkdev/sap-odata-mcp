# sap-odata-mcp

> Approval-gated SAP S/4HANA reads and sales order writes for MCP clients, with a license-free local sandbox.

## Architecture

```mermaid
flowchart LR
    Agent["Claude Code / Codex / MCP client"] -->|"stdio or Streamable HTTP"| MCP["MCP server"]
    MCP --> Policy["policy.yaml"]
    MCP -->|"allowlisted OData v2/v4 GET"| SAP["SAP S/4HANA or local mock"]
    MCP -->|"enqueue draft or status request"| Queue["Private approval queue"]
    Operator["Human operator"] -->|"show, approve, or reject"| CLI["Approval CLI"]
    CLI --> Queue
    CLI --> Policy
    CLI -->|"only after approval: CSRF handshake + POST"| SAP
    MCP --> Audit["JSON Lines audit log"]
    CLI --> Audit
```

## Quick start: local sandbox

Requires Node.js 20+ and npm. No SAP license or credentials are needed.

```sh
npm ci
npm run build
npm run mock                          # terminal 1; listens on 127.0.0.1:3001
```

For stdio, let your MCP client start `node dist/main.js stdio` using the config below. For HTTP, start it in another terminal:

```sh
export MCP_HTTP_TOKEN="$(node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))")"
SAP_SANDBOX=1 npm start -- http       # http://127.0.0.1:3000/mcp
```

Or use Docker Compose instead of the Node processes above (generate and export a token as shown above or with a password manager):

```sh
docker compose up --build -d --wait
curl -fsS http://127.0.0.1:3001/healthz
docker compose down                   # preserves approval and audit data
```

Compose publishes both ports on loopback. Sandbox business data resets when the mock restarts; the queue and audit log remain in the `mcp-data` volume. Use only one local setup at a time, as they use the same ports.

### Claude Code

Streamable HTTP:

```sh
claude mcp add --transport http sap-odata http://127.0.0.1:3000/mcp \
  --header "Authorization: Bearer $MCP_HTTP_TOKEN"
```

Or stdio (from the repository root):

```sh
claude mcp add --transport stdio \
  --env SAP_SANDBOX=1 --env POLICY_PATH="$PWD/policy.yaml" \
  --env APPROVALS_DIR="$PWD/var/approvals" --env AUDIT_LOG_PATH="$PWD/var/audit.jsonl" \
  sap-odata -- node "$PWD/dist/main.js" stdio
```

### Codex

In `~/.codex/config.toml`, use **one** of the following. With HTTP, export the same `MCP_HTTP_TOKEN` in the environment that launches Codex:

```toml
[mcp_servers.sap_odata]
url = "http://127.0.0.1:3000/mcp"
bearer_token_env_var = "MCP_HTTP_TOKEN"
```

For stdio, replace `/absolute/path/to/sap-odata-mcp` with your checkout:

```toml
[mcp_servers.sap_odata]
command = "node"
args = ["/absolute/path/to/sap-odata-mcp/dist/main.js", "stdio"]

[mcp_servers.sap_odata.env]
SAP_SANDBOX = "1"
POLICY_PATH = "/absolute/path/to/sap-odata-mcp/policy.yaml"
APPROVALS_DIR = "/absolute/path/to/sap-odata-mcp/var/approvals"
AUDIT_LOG_PATH = "/absolute/path/to/sap-odata-mcp/var/audit.jsonl"
```

## Tools and approval walkthrough

| Read tool | Default SAP OData v2 collection |
| --- | --- |
| `list_business_partners` | `API_BUSINESS_PARTNER/A_BusinessPartner` |
| `list_sales_orders` | `API_SALES_ORDER_SRV/A_SalesOrder` |
| `list_purchase_orders` | `API_PURCHASEORDER_PROCESS_SRV/A_PurchaseOrder` |
| `list_invoices` | `API_SUPPLIERINVOICE_PROCESS_SRV/A_SupplierInvoice` |
| `list_stock_levels` | `API_MATERIAL_STOCK_SRV/A_MatlStkInAcctMod` |

The sandbox serves each collection with v2 and v4 response envelopes. Try asking your client to list business partners, or call `list_business_partners` with:

```json
{
  "top": 2,
  "skip": 0,
  "select": ["BusinessPartner", "BusinessPartnerFullName"],
  "orderBy": { "field": "BusinessPartner", "direction": "asc" },
  "filters": [{ "field": "BusinessPartnerCategory", "op": "eq", "value": "2" }]
}
```

The optional arguments map to `$top`, `$skip`, `$select`, `$orderby`, and `$filter`. Filters support AND-combined comparisons (`eq`, `ne`, `gt`, `ge`, `lt`, `le`); use the EDM field's literal type. For decimal fields, use a number or decimal string (such as `"1234.50"` to preserve precision); the server adds the `M` suffix for v2 only. Raw query text, navigation/expansion, and upstream next links are not supported. Supply `skip` to request another page when the SAP service supports offset paging. Fixtures are fictional German manufacturing customers and suppliers, with linked sales, purchasing, invoice and inventory records.

Write tools are available only when policy permits them and a matching SAP adapter is configured. In sandbox mode both adapters are configured by default. To request a draft, call `request_draft_order` with:

```json
{
  "SoldToParty": "1000001",
  "SalesOrganization": "DE10",
  "SalesOrderType": "OR",
  "DistributionChannel": "10",
  "OrganizationDivision": "00",
  "PurchaseOrderByCustomer": "TEST-REF-01",
  "Items": [{ "Material": "WELLE-25", "RequestedQuantity": 20, "RequestedQuantityUnit": "ST" }]
}
```

To request a status update, call `request_order_status_update` with `{"SalesOrder":"5000000010","status":"blocked"}` (or `"open"`). Both return `{ "approvalId": "...", "status": "pending" }` without calling SAP. **An operator**, not the MCP client, reviews the full target and payload before deciding:

```sh
export SAP_SANDBOX=1
npm run approvals -- list
npm run approvals -- show APPROVAL_ID
npm run approvals -- approve APPROVAL_ID   # or: reject APPROVAL_ID
```

For Compose, use `docker compose exec mcp node dist/approve.js list`, `show APPROVAL_ID`, `approve APPROVAL_ID`, or `reject APPROVAL_ID`. A successful draft appears at `http://127.0.0.1:3001/sandbox/sales-order-drafts`. For status updates, read the order again; the mock maps open/blocked to `A`/`B` in `OverallSDProcessStatus` for demonstration only.

## Policy, audit, and deployment

- `policy.yaml` is deny-by-default: only listed entities and write kinds are permitted. `maxRows` sets both the default and the hard per-call cap. `redactFields` removes listed fields from read results and disallows selecting, filtering, or sorting on them. For write inputs it masks those fields in the audit log without altering the approved payload. Restart the MCP process after changing policy; the approval CLI reloads policy at each invocation.
- `var/audit.jsonl` has an event for each tool dispatch, including denied or invalid calls: timestamp, configured actor, tool, OData route/query (filter literals masked), redacted write payload when applicable, outcome, approval status/ID and latency in milliseconds. Decisions and SAP write results are separate events correlated by approval ID. Transport authentication or protocol failures before tool dispatch are not tool events.
- `var/approvals` stores full payloads for operator review. Restrict this directory, the log, configuration, and credentials to trusted service/operator accounts. An actor with operating-system access to the protected state or SAP write credentials can bypass the workflow. In particular, stdio under an agent that has shell access as the same user is a development setup, not an isolation boundary.
- For enterprise deployments, run the MCP process behind an HTTPS proxy on a private network; keep the approval CLI, queue filesystem, and SAP write credentials outside agent reach. Use a read-only SAP principal for the MCP process and a separate, least-privilege write principal for the CLI. Set an operator-controlled `MCP_ACTOR` per deployment or client identity: the built-in HTTP endpoint supports a single bearer credential and does not accept actor claims from requests. The endpoint is stateless JSON Streamable HTTP; it does not offer browser access, an SSE stream, or an approval API. Use your platform's identity gateway, audit retention, and queue capacity controls for shared deployments.
- A local filesystem lock serializes decisions for each request; a rejected or dispatched request cannot be replayed. The server does not retry mutations. For `failed` or stranded `executing` records, reconcile with SAP before submitting another request; a timeout cannot tell whether SAP committed the operation. Do not remove an executing record's lock to replay it. This is a single-host filesystem queue, not a distributed transaction or tamper-evident logging system.

### Connecting to a real SAP system

| Environment variable | Behavior |
| --- | --- |
| `SAP_BASE_URL` | SAP origin, e.g. `https://sap.example.com`; defaults to the local mock origin. |
| `SAP_BEARER_TOKEN` or `SAP_USERNAME` + `SAP_PASSWORD` | Optional upstream auth; credentials require HTTPS. Inject secrets through your platform rather than committing them. |
| `SAP_ODATA_VERSION` | `v2` (default) or `v4` response handling. |
| `SAP_<ENTITY>_PATH`, `SAP_<ENTITY>_VERSION` | Per-entity path and protocol overrides, e.g. `SAP_PURCHASE_ORDERS_PATH=/sap/opu/odata4/.../PurchaseOrder` plus `SAP_PURCHASE_ORDERS_VERSION=v4`. Use the exact published entity collection and compatible field names. The default v4 paths are sandbox-only, not production SAP URLs. |
| `SAP_WRITE_DRAFT_PATH`, `SAP_WRITE_STATUS_PATH`, `SAP_CSRF_PATH` | Same-origin write adapter collection/actions and CSRF handshake route. No writes are configured by default outside sandbox mode. |
| `SAP_SANDBOX` | Set to `1` only for the local mock; enables default sandbox write paths. |
| `POLICY_PATH`, `APPROVALS_DIR`, `AUDIT_LOG_PATH` | Override policy and state paths; configure the CLI and MCP server consistently. |
| `MCP_HTTP_HOST`, `MCP_HTTP_PORT`, `MCP_HTTP_TOKEN`, `MCP_ACTOR` | HTTP defaults to loopback on port 3000 and requires a strong bearer token of at least 24 characters. Actor defaults to the local OS account and also applies to stdio. |

Sales-order draft and status writes are site-specific. Configure an SAP-side integration adapter that accepts the strict JSON arguments documented above via POST, handles CSRF/session validation, enforces business authorization, and maps them to the site's supported draft or status action. Return a successful 2xx only once the operation has been applied or the draft stored. **Do not** point the draft adapter at a live order-create collection. The sandbox demonstrates both contracts; live S/4HANA interoperability needs validation against the target system and its service metadata.

## Development

```sh
npm run lint
npm run typecheck
npm run build
npm test
```

GitHub Actions runs these checks on Node.js 20 and 22. The Vitest suite includes real SDK client → Streamable HTTP MCP → mock SAP integration, including approval, rejection, audit redaction, and OData v2/v4 reads.
