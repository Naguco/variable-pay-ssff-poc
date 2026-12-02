# Variable-pay eligibility PoC

CAP Node.js backend and SAPUI5 review application. **One manually triggered, one-time batch job** retrieves approved SuccessFactors LOA across employees, persists the targeted replication, then resolves company country and calculates eligibility for the entire discovered employee population. Optionally, a job can be restricted to **selected employees** (up to 50 userIds). From the execution page, the saved results can be **sent to SuccessFactors**; this writeback is **simulated** in the PoC and designed for a custom MDF object through the [MDF OData API](https://help.sap.com/docs/successfactors-platform/sap-successfactors-api-reference-guide-odata-v2/mdf-odata-api). No continuous synchronization.

This PoC was built to demonstrate why CAP was chosen for this business case, illustrating how it supports SuccessFactors integration, configurable business rules, calculation persistence, and an API-driven review frontend.

> **Not production-ready:** This PoC lacks production authentication and a production database binding, and has not been tested against a live SuccessFactors instance. Before using it beyond demonstration purposes, review the project, adapt the business logic to the customer's requirements, configure the necessary security and database services, and perform the appropriate functional, integration, and security validations.

## Run the synthetic demo

Requires Node.js 22 or newer and npm. From the project root:

```sh
npm install
npm install --prefix app/eligibility
npm run demo
```

Open **http://localhost:4004/variablepay.eligibility/index.html**. CAP serves the UI and OData service together; do not start a separate UI5 server.

The demo profile is explicitly synthetic, does not contact SuccessFactors, and stores its runs in memory. Its database resets on restart. Input fixtures are in `srv/demo/employee-time.json`;

### Demo batch (2026 reporting dates)

In **Executions**, choose **New execution**, select the reporting dates, keep **All employees**, and press **Start batch job**. One job replicates eight approved LOA records and calculates all five employees below. Its dedicated execution page shows progress and replication, not eligibility details. Choose **View calculations**, then select an employee result to review it. Back on the execution page, **Send results to SuccessFactors** runs the simulated writeback (see [Sending results to SuccessFactors](#sending-results-to-successfactors)).

| userId | Scenario | Expected non-eligible days for all of 2026 |
|---|---|---:|
| `12345678` | February career break plus two maternity records accumulating to 199 days | 47 |
| `180` | Exactly 180 maternity calendar days | 0 |
| `181` | 181 maternity calendar days | 1 |
| `cross-year` | Family leave crosses January; annual allowance resets | 63 |
| `overlap` | Career break overlaps deductible maternity | 93 |

The `12345678` result in that batch contains:

| From | Through (inclusive) | Eligible |
|---|---|---|
| 2026-01-01 | 2026-01-31 | Yes |
| 2026-02-01 | 2026-02-28 | No |
| 2026-03-01 | 2026-09-26 | Yes |
| 2026-09-27 | 2026-10-15 | No |
| 2026-10-16 | 2026-12-31 | Yes |

The 180-day allowance counts LOA days only, not gaps between records. This employee has 92 maternity days in March–May and 88 more in July–September 26; September 27 is qualifying day 181.

### Job for selected employees

In the **New execution** dialog, choose **Selected employees** and enter one or more SuccessFactors userIds (press Enter after each, up to 50). The job then:

- requests `EmployeeTime` only for those userIds (`(userId eq '…' or …)` is added to the filter, and every returned record is checked again);
- calculates exactly those employees, **including employees without relevant approved LOA**, who get a fully eligible result instead of being skipped;
- records the scope on the execution (`employeeScope` = `SELECTED`, `selectedEmployees`), shown on the execution page and in the history list.

In the demo, selecting `12345678` and `no-leave` produces two results: 47 non-eligible days for `12345678`, and a fully eligible year for `no-leave`.

## Run against destinations

Create the shared `sf-sandbox` destination and configure its authentication in BTP. Both remote services use it, with separate paths:

| Destination | Resource | Purpose |
|---|---|---|
| `sf-sandbox` | `EmployeeTime` | Relevant approved LOA records |
| `sf-sandbox` | `EmpJob` | `countryOfCompany`, filtered by matching `userId` |

**The destination URL should contain only the sandbox host**, matching the configured `credentials.path` below. CAP constructs the request as **destination URL + credentials.path + entity path**. No endpoint host or secrets are hardcoded in application configuration. Configure any required API-key header in the shared destination, not in source code. The separate `sf-empjob` destination is no longer used by this application.

The remote services are declared using standard CAP configuration in `package.json`:

```json
{
  "cds": {
    "requires": {
      "SFEmployeeTime": {
        "kind": "odata-v2",
        "credentials": { "destination": "sf-sandbox", "path": "/successfactors/odata/v2", "requestTimeout": 30000 }
      },
      "SFEmpJob": {
        "kind": "odata-v2",
        "credentials": { "destination": "sf-sandbox", "path": "/successfactorsfoundation/odata/v2", "requestTimeout": 30000 }
      }
    }
  }
}
```

The paths were declared according to API Business Hub, whoever uses this PoC against live SSFF systems, will need to adapt the paths if necessary to point to the proper endpoints

The adapter uses `cds.connect.to("SFEmployeeTime")` and `cds.connect.to("SFEmpJob")`, followed by the CAP remote service's `send({ method: "GET", path })` API. CAP appends the configured service paths, then `/EmployeeTime` or `/EmpJob`. CAP owns destination resolution, authentication, and timeouts. There are no direct application calls to Cloud SDK destination/HTTP APIs; the SDK packages remain installed because CAP uses them internally.

If a destination URL already includes its OData service root, remove the corresponding `credentials.path` from the CAP configuration to avoid duplicating that path. Do not configure the URL to end at the individual entity set; the adapter appends that entity.

These are path-based OData reads, so a remote CDS model is not required. No full tenant metadata import is claimed: the adapter follows the supplied response contract. If later switching to CQN/model-based queries, import the tenant's actual metadata and add the `model` references to `cds.requires`.

Bind your Destination service locally using CAP hybrid tooling. For example, replace the placeholder with your service-instance name:

```sh
npx cds bind -2 <destination-service-instance>
npm run deploy:local
npx cds bind --exec -- npm run watch
```

`cds bind --exec` makes the locally resolved service binding available to CAP's remote-service destination resolution through the process environment. Include any additional authentication/service bindings required by your destination setup. Do not commit private binding files or credentials.

The default profile is **live**. It does not silently substitute fixture leave when a destination fails. The live database is `db.sqlite`; deploy it once before the first live start. `npm start` also runs live, provided resolved bindings are already in its environment. `npm run watch:demo` provides a watch-mode synthetic demo instead.

The initial live form uses 2017 dates because the provided EmployeeTime sample contains relevant leave in that year. There is no employee selector: retrieval is filtered by configured types, approval and dates, not by userId.

If upgrading the earlier scaffold, deploy the revised database schema before starting live mode. Existing saved results are retained, but deployment can reseed the demo time-type codes; preserve any customer-edited configuration before redeploying.

**Live destination authentication and retrieval must be verified in your locally bound environment.** Tests include actual CAP remote-service connections to named destinations backed by a local mock HTTP server, plus simulated failure cases; they do not establish access to either SuccessFactors tenant.

## Calculation flow

1. Start a job for the user-selected reporting period and snapshot its stored time-type configuration. The HTTP action returns immediately; the background worker runs once. Another trigger is rejected while a job is active.
2. Fetch approved `EmployeeTime` records across **all users**, filtering by configured deductible type and date overlap. Retrieve all continuation pages.
   - Full-deduction types: records overlapping the selected reporting period.
   - Threshold types: records overlapping January 1 of the first reporting year through the selected end date. Earlier leave in that year is required for annual accumulation.
3. Normalize and **persist the entire targeted LOA replication before any country lookup or employee calculation**. Group by distinct `userId` to establish the calculation population. Each employee is calculated once in this job.
4. For each discovered employee, query `EmpJob` with matching `userId` and `asOfDate` equal to the calculation start. Use `countryOfCompany` from the applicable job record, selecting the latest sequence for the applicable effective date.
5. If no applicable job/country exists, use **Sweden (`SWE`)**, marked `POC_FALLBACK`. An authentication/network failure is not a missing-country result: that employee fails, while the remaining employees continue.
6. Calculate from the **persisted replication**, using inclusive calendar days. `quantityInDays` is retained for comparison but never drives eligibility.
7. Save each employee's run, applied rules, LOA evidence, annual counters, and slices atomically, together with job progress. The UI automatically refreshes active-job progress and exposes replication, employee outcomes, results and job history.
8. Optionally send the saved results of a finished execution to SuccessFactors (simulated; see below).

## Sending results to SuccessFactors

### Current behaviour (simulated)

On a finished execution with at least one successful employee result, **Send results to SuccessFactors** asks for confirmation and calls the `sendResultsToSuccessFactors` action. The backend:

1. Rejects unknown executions (`404`), running executions (`409`) and executions without saved results (`400`).
2. Builds the MDF upsert payload from the saved results: one record per employee and reporting period, with its eligibility periods as composite children (`srv/lib/mdf-publisher.js`).
3. **Simulates** the remote call: it waits `cds.variablePay.mdf.simulatedDelayMs` (default 1,500 ms), logs `MDF upsert prepared (simulated, not sent)` with record counts, and transfers nothing.
4. Records the latest transfer on the execution (`sentAt`, `sentEmployees`, `sentPeriods`, `sendMessage`) and returns a summary. The UI then shows a success message and the send time.

Failed employees are not included. Sending again is allowed; because each record has a stable key, a real upsert would overwrite the earlier values instead of creating duplicates.

### Target design: custom MDF object via the MDF OData API

The intended integration writes results to a **custom MDF generic object** exposed through the [MDF OData API](https://help.sap.com/docs/successfactors-platform/sap-successfactors-api-reference-guide-odata-v2/mdf-odata-api), using the OData V2 [upsert](https://help.sap.com/docs/successfactors-platform/sap-successfactors-api-reference-guide-odata-v2/upsert) operation. The object and field names below are a **proposal**; confirm them with the SuccessFactors administrator and adjust `cds.variablePay.mdf` and `buildUpsertPayload` accordingly.

**Parent object `cust_VariablePayEligibility`**, effective dating *None* (key: `externalCode`):

| Field | MDF type | Content |
|---|---|---|
| `externalCode` | String | `<userId>_<periodStart>_<periodEnd>`: stable per employee and reporting period |
| `cust_userId` | User | SuccessFactors `userId` |
| `cust_periodStart`, `cust_periodEnd` | Date | Reporting period |
| `cust_eligibleDays`, `cust_nonEligibleDays`, `cust_totalDays` | Number | Day totals |
| `cust_eligibleShare` | Decimal | Eligible share in percent |
| `cust_countryOfCompany` | String | Country used for the calculation |
| `cust_calculationJobId`, `cust_calculationRunId`, `cust_ruleVersion` | String | Traceability back to this application |
| `cust_periods` | Composite association (1:M) | Eligibility periods |

**Composite child `cust_VariablePayEligibilityPeriod`** (keys: `externalCode` and the inherited `cust_VariablePayEligibility_externalCode`): `externalCode` (period sequence), `cust_startDate` and `cust_endDate` (Date), `cust_days` (Number), `cust_eligible` (Boolean), `cust_reason` (String, 255).

Relevant rules from the SAP API reference:

- [Exposing Custom MDF Objects to OData API](https://help.sap.com/docs/successfactors-platform/sap-successfactors-api-reference-guide-odata-v2/exposing-custom-mdf-objects-to-odata-api): set **API Visibility** to **Editable** in *Configure Object Definitions* (Read Only allows queries only). The metadata refreshes automatically after a while, or manually in *Admin Center > OData Metadata Refresh and Export* or with `GET /odata/v2/refreshMetadata`.
- [Data Mapping Between MDF and OData API](https://help.sap.com/docs/successfactors-platform/sap-successfactors-api-reference-guide-odata-v2/data-mapping-between-mdf-and-odata-api): the object code becomes the entity name; a non-effective-dated object is keyed by `externalCode`; a composite child is keyed by its `externalCode` plus `<ParentEntityName>_externalCode`; MDF *Date* fields are `Edm.DateTime` (`/Date(<ms>)/`); *User*, *Generic Object* and *Picklist* fields appear as a string property plus a `…Nav` navigation property. Composite children are exposed only if their parent is exposed.
- [Upsert](https://help.sap.com/docs/successfactors-platform/sap-successfactors-api-reference-guide-odata-v2/upsert): `POST /odata/v2/upsert` inserts records that do not exist and updates those that do. One failed record does not affect the others, so the response must be checked per record.
- [Permissions for MDF OData API Entities](https://help.sap.com/docs/successfactors-platform/sap-successfactors-api-reference-guide-odata-v2/permissions-459cfbd7552b4fb0a4bc97a59c0805ab): the technical user needs *Access to non-secured objects* or, for a secured object, the entity-level edit permission. Avoid *Admin access to MDF OData API* for this integration; it overrides all entity-level permissions.

Example of one record as built by `buildUpsertPayload` (shortened):

```http
POST /odata/v2/upsert?$format=json
Content-Type: application/json

[
  {
    "__metadata": { "uri": "cust_VariablePayEligibility('12345678_2026-01-01_2026-12-31')", "type": "SFOData.cust_VariablePayEligibility" },
    "externalCode": "12345678_2026-01-01_2026-12-31",
    "cust_userId": "12345678",
    "cust_periodStart": "/Date(1767225600000)/",
    "cust_periodEnd": "/Date(1798675200000)/",
    "cust_eligibleDays": 318,
    "cust_nonEligibleDays": 47,
    "cust_eligibleShare": "87.12",
    "cust_periods": [
      {
        "__metadata": { "uri": "cust_VariablePayEligibilityPeriod(cust_VariablePayEligibility_externalCode='12345678_2026-01-01_2026-12-31',externalCode='1')", "type": "SFOData.cust_VariablePayEligibilityPeriod" },
        "cust_VariablePayEligibility_externalCode": "12345678_2026-01-01_2026-12-31",
        "externalCode": "1",
        "cust_startDate": "/Date(1767225600000)/",
        "cust_endDate": "/Date(1769817600000)/",
        "cust_days": 31,
        "cust_eligible": true
      }
    ]
  }
]
```

### Steps to make the writeback real

1. Create both objects in SuccessFactors with **API Visibility: Editable**, refresh the OData metadata, and grant the integration user the permissions above.
2. Declare the MDF OData service as a CAP required service on the shared destination, next to the existing ones. The path is the tenant's OData V2 service root:

   ```json
   "SFMdf": {
     "kind": "odata-v2",
     "credentials": { "destination": "sf-sandbox", "path": "<OData V2 service root, e.g. /odata/v2>", "requestTimeout": 30000 }
   }
   ```

3. In `sendToSuccessFactors`, replace the simulated delay with `(await cds.connect.to('SFMdf')).send({ method: 'POST', path: '/upsert?$format=json', data: records })`, send records in batches that stay within the MDF service limit, and evaluate the per-record status in the response.
4. Store per-employee transfer outcomes (for example on `JobEmployees`) so partial failures are visible and can be re-sent, and replace the "simulated" wording in the UI.

## Frontend organization

The application has three separate navigation sections:

- **Executions**: one-time batch trigger (all employees, or selected userIds) and execution history. An execution detail page shows dates, status, progress, counts, employee processing outcomes, replicated records and applied configuration. **Send results to SuccessFactors** writes the execution's results back (simulated) and the page then shows when they were sent; the history list shows which executions were sent. **View calculations** opens results filtered to that execution.
- **Calculations**: saved eligibility results, searchable by execution, employee and country. Opening an employee result navigates to its own detail page with separate tabs for eligibility periods, LOA inputs, annual thresholds and evidence/rules. **View execution** returns to the source job. There is no job trigger in this section.
- **Time-type rules**: configuration editing, save/discard and adding/removing time types. Pending rule changes are retained when navigating, and must be saved or discarded before starting a job.

The source mode is a small header badge. PoC assumptions and synthetic-demo guidance are available from the help button rather than repeated banners. Execution polling is active only while viewing a running execution and stops when navigating away.

Routes can be bookmarked or reloaded:

| Hash route | Screen |
|---|---|
| Empty hash | Executions |
| `#/executions/<UUID>` | Execution detail |
| `#/calculations` | All calculation results |
| `#/calculations?execution=<UUID>` | Results for an execution |
| `#/calculations/<UUID>` | Employee eligibility detail |
| `#/rules` | Time-type configuration |

## Batch population and outcomes

For a whole-population job, the population is all employees found in relevant approved LOA within the retrieval window—not an employee-master roster. In such a job, employees with no matching LOA, sickness-only leave, or non-approved leave do not receive a result. A job for selected employees calculates exactly the requested userIds; those without relevant LOA are fully eligible. Threshold records below 180 days still participate because they can accumulate with other records; their result can remain fully eligible.

Job statuses: `QUEUED` → `REPLICATING` → `CALCULATING` → `COMPLETED` or `COMPLETED_WITH_ERRORS`. A replication-level failure is `FAILED`; completed employee results and any persisted replication remain available for review.

## Configurable demo rules

| Code | Arbitrary PoC mapping | Rule |
|---|---|---|
| `LOATT` | Career break | Every applicable day deducted |
| `TT_MATERNITY` | Maternity | First 180 qualifying days per calendar year exempt |
| `UK_PARENTAL` | Family-related | Separate 180-day allowance per calendar year |
| `STD` | Sickness | Excluded from deductible retrieval/calculation |

These assignments do **not** assert the real business meaning of the source codes. Use the **Time-type rules** screen to add/remove customer codes and edit rules/allowances; save changes before starting a job. The service also exposes CRUD on `TimeTypes`.

### Import time-type rules from CSV

Choose **Import CSV** in the rules table. Select a UTF-8, comma-separated `.csv` file, review the validated preview and add/update counts, then choose **Import rules**. Cancel closes the preview without saving. The import merges by `code`: matching codes are updated, new codes are added, and rules absent from the file are kept.

Example (`examples/time-type-rules.csv`):

```csv
code,name,rule,thresholdDays
LOATT,Career break,FULL,0
TT_MATERNITY,Maternity leave,THRESHOLD,180
UK_PARENTAL,Family leave,THRESHOLD,180
STD,Sickness,NONE,0
```

- The four headers are required; their order may vary. Quote descriptions containing commas, quotes or newlines.
- Codes and descriptions must be non-empty, with maximum lengths of 40 and 100 characters.
- Rules must be `FULL`, `THRESHOLD` or `NONE`; allowances must be whole numbers from 0 through 366. Use 0 for full/no-deduction types; their allowance is not used in calculations.
- Duplicate codes, malformed CSV and invalid values reject the entire file. Errors identify the CSV line. Limits: 1 MiB and 5,000 rules.
- Preview and import are validated by CAP. Import is revalidated and merged in one request transaction; historical rule snapshots and calculation results are unchanged.
- Save or discard pending edits before importing, to avoid silently overwriting them.

API actions: `POST /eligibility/previewTimeTypeRules` and `POST /eligibility/importTimeTypeRules`, each with a JSON body containing the `csv` text. Preview returns the rows and proposed operations without writing anything. Import returns added/updated counts. The service accepts JSON payloads up to 3 MiB to accommodate the encoded CSV; the CSV itself is limited to 1 MiB.

### Delete all time-type rules

Choose **Delete all rules** and confirm the warning. This deletes the current configuration only. Saved executions, replicated LOA, applied-rule snapshots and eligibility results remain available. It cannot be undone; add or import at least one deductible rule before starting another execution. The button is disabled when there are no rules, and pending edits must first be saved or discarded.

API action: `POST /eligibility/deleteAllTimeTypeRules` with `{}`. It returns the number of deleted rules. This shares the application's existing local-PoC authorization scope; apply appropriate administrator roles before exposing configuration management in production.

Allowance counters are separate per configured time-type code, reset each January 1, and count overlapping records of the same type once. Deductions across all types are a union: no calendar day is deducted twice. Slices may split when the explanation changes, even if eligibility remains No.

Snapshots retain threshold records used to consume the annual allowance even when they fall before the selected period or cause no deduction themselves. Totals are clipped to the selected period. Jobs, replication and employee calculations are read-only through the API and retain their original rules after configuration edits. A new job retrieves fresh data for the full population and creates new results.

## API

OData V4 service root: `/eligibility/`.

```http
POST /eligibility/startCalculation
Content-Type: application/json

{
  "periodStart": "2026-01-01",
  "periodEnd": "2026-12-31"
}
```

Add `"employeeIds": ["12345678", "181"]` to restrict the job to those employees (up to 50 userIds; blank or duplicate entries are cleaned up, and IDs with commas or over 100 characters are rejected).

Send the saved results of a finished execution to SuccessFactors (simulated):

```http
POST /eligibility/sendResultsToSuccessFactors
Content-Type: application/json

{ "jobId": "<UUID>" }
```

It returns `mode` (`SIMULATED`), `target`, `employeeCount`, `periodCount`, `sentAt` and `message`.

The `startCalculation` response contains the queued job UUID. Review `/CalculationJobs(<UUID>)` for progress, `/ReplicatedTimes?$filter=job_ID eq <UUID>` for saved replication, and `/JobEmployees?$filter=job_ID eq <UUID>` for employee outcomes. Results are `/CalculationRuns?$filter=job_ID eq <UUID>`; review an individual result at `/CalculationRuns(<UUID>)?$expand=inputs,counters,slices,rules`. Follow OData pagination for collection reads. The `Settings` entity describes the active input mode.

External OData V2 services are consumed through CAP required remote services; CAP exposes the application-facing API as OData V4. The adapter handles CAP's normalized collection arrays and `$next` paging metadata, retaining the server-provided continuation query while always issuing requests against the configured service and entity—not an absolute continuation host.

## Validation and limitations

### Remote troubleshooting logs

Restart live mode after code changes and rerun the job:

```sh
npx cds bind --exec -- npm run watch
```

The `successfactors` logger prints each request's CAP service, destination name, composed request path, page, duration and record count. Failures include the original remote HTTP status from CAP's nested `reason`/`cause`, sanitized actual request URL, request-header names, authorization **scheme only**, selected response headers (including `WWW-Authenticate` and correlation IDs), and a redacted response body limited to 2,000 characters.

The `eligibility` logger shows replication counts, job/employee IDs, processing stages (`COUNTRY_LOOKUP`, `CALCULATING`, `SAVING_RESULT`) and completion totals. Successful remote response bodies and complete credential/header objects are never printed by these application loggers. Credentials, API keys, authorization tokens, cookies and paging tokens are redacted. Logs include employee identifiers for this local PoC; handle them as sensitive diagnostic data.

An EmpJob `401` is logged as `service: SFEmpJob`, `destination: sf-sandbox`, `remoteStatus: 401`, even though CAP wraps it as a `502`. Verify the shared destination's authentication and remote API access. A host-only URL without authentication will not authenticate to a protected SuccessFactors endpoint. The Sweden fallback is only for a successful lookup with missing job/country, not an authentication failure.

### Tests

```sh
npm test
```

Frontend smoke tests run against an already-started **synthetic demo only**:

```sh
npm run demo
```

In another terminal:

```sh
npm run test:ui
```

Set `UI_BASE_URL` if the demo is on a different port. Run against an isolated demo: the smoke test covers separated execution/results screens, a batch trigger, the simulated send to SuccessFactors, execution-scoped filters, employee detail tabs, deep-link reload, rule editing, CSV preview/cancel/import, confirmed delete-all, pending-change protection and mobile width. It refuses to start jobs against live mode and restores the original demo rules afterward. If Chromium is unavailable, install it with `npx puppeteer browsers install chrome`.

Tests cover the simulated MDF writeback (payload keys, dates, re-send, rejection of unknown/running/result-less executions), CAP required-service destination resolution, V2 response/paging normalization, encoded query parameters, whole-population triggering, replication-before-calculation ordering, isolated employee failures, empty/failed batches, duplicate-trigger rejection, inclusive dates, day 180/181, annual accumulation/reset, pre-period inputs, separate allowances, overlaps, safe continuation handling, country lookup/fallback, configuration validation, OData persistence, and immutable history. UI5 MCP linting and headless-browser batch/review smoke tests are also used during development.

- Selected periods are limited to 3,660 days; source retrieval to 10,000 records and 1,000 pages. Requests time out after 30 seconds per remote page.
- Closed, approved LOA only. Open-ended leave is rejected; return-date adjustments, working schedules and partial-day eligibility are out of scope.
- Country is one reference value for the run, not an effective-dated eligibility split. Rules are globally configured for this PoC, not country-specific.
- The one-time worker runs inside a single CAP process. A server restart marks unfinished jobs `FAILED`, retaining completed results; no automatic resume/retry or recurring schedule. For production-scale execution, use a durable queue/worker and multi-instance locking.
- Writeback to SuccessFactors is simulated: the MDF upsert payload is built and logged as a summary, but not transferred. The MDF object itself does not exist yet.
- No award amount, employment/proration rules beyond LOA, or production deployment.
- This is a **local PoC without production authentication/authorization or employee-data retention controls**. Do not expose it publicly or use production employee data without adding those controls.
- Production dependency audit is clean; development tooling has transitive npm audit findings. Do not deploy the development server as a production service.

## Main files

- `db/schema.cds`: configuration, jobs, targeted replication and saved employee results.
- `srv/lib/successfactors-client.js`: destination-aware, filtered, paginated remote reads.
- `srv/lib/employee-time-source.js`: live versus explicitly selected synthetic source.
- `srv/lib/calculator.js`: pure annual-calendar-day eligibility engine.
- `srv/lib/batch-job.js`: replicate-first worker, employee iteration, progress and failure isolation.
- `srv/lib/diagnostics.js`: bounded, credential-redacted remote-error diagnostics.
- `srv/lib/mdf-publisher.js`: MDF upsert payload builder and the simulated send to SuccessFactors.
- `srv/eligibility-service.js`: one-time batch action, job scheduling and the send-results action.
- `app/eligibility/webapp/view/Main.view.xml`: navigation shell and routed page container.
- `app/eligibility/webapp/view/Executions.view.xml` and `ExecutionDetail.view.xml`: job execution and monitoring.
- `app/eligibility/webapp/view/Calculations.view.xml` and `CalculationDetail.view.xml`: result list and eligibility review.
- `app/eligibility/webapp/view/Rules.view.xml`: independent time-type configuration.
- `app/eligibility/webapp/view/fragment/`: focused calculation-detail tabs and new-execution dialog.
