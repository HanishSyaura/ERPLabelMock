# Development plan – Label printing Manufacturing ERP

Scope is fixed by the master brief: **BOM → Planning → Shopfloor → QC**, following
the TBS ERP Manufacturing menu structure, plus the minimum supporting
functions (sign-in, users, roles, audit). No sales, purchasing, finance,
general inventory, warehouse, costing or dispatch modules.

## Stack

As specified in the brief, because the project folder was empty (no existing
architecture to preserve):

| Layer | Choice |
| --- | --- |
| Frontend | React 19, TypeScript 5.9, Vite 8, Tailwind CSS 4, React Router 7, TanStack Query 5, lucide-react (Recharts added in Phase 6) |
| Backend | Node.js 24, Express 5, TypeScript, zod 4, pino |
| Database | MySQL 8.4 LTS, Prisma 7 (`prisma-client` generator + `@prisma/adapter-mariadb`) |
| Auth | Server-side sessions (httpOnly cookie, token stored as SHA-256), CSRF header, argon2id + pepper |

## Phase status

| Phase | Content | Status |
| --- | --- | --- |
| 1 – System Foundation | Architecture, auth, users, roles & permissions, audit trail, navigation, shared UI, API conventions, number sequences | **Done** (see "Phase 1 delivered") |
| 2 – BOM | Parent Code (artwork + label description) → Component Codes (components), independent artwork and component revisions, duplicate detection, material reference list | **Done** (see "Phase 2 delivered") |
| 3 – Planning | Production Job Order, Job Order, Daily Job Information, MRS, MRS Additional Issued, Production Order Complete Utility, Machine, Machine Category, Process | **Done** – all menu pages built; Pre-Plan removed on 2026-11-23 at the user's request (see "Phase 3 / 4 completion delivered") |
| 4 – Shopfloor | Routine masters, Machine Output Control, WIP Check In/Out, MRS Return/Reject, Scrap, handheld scanning UI | **Done** – all seven menu pages built; material movements are desktop screens for now (handheld screens for them not built) |
| 5 – QC | IQC, OQC, inspection templates, Shipping Label, Defect Master | **Done** (2026-11-23) – built on the assumptions under C |
| 6 – Integration & Reporting | Dashboards and reports from transaction data | Reports and Traceability delivered 2026-12-14; integration open |
| 7 – Testing & Optimisation | UAT, scanner/device testing, performance | – |

## Phase 1 delivered

Backend (`server/`)
- `createApp()` builds the Express app for server and tests; all routes under `/api/v1`.
- Responses `{ data }` / `{ data, meta }`; errors thrown as `AppError`, rendered once as problem+json with field `issues`.
- zod validation for every body/query/param (`lib/http.ts`).
- Sessions: 12 h absolute, 120 min idle (configurable); CSRF token required on unsafe requests; per-IP sign-in limiter; account lock after 5 failures for 15 min; same message for unknown user and wrong password.
- Forced password change (new users, admin resets) blocks every other route until done; changing the password signs out other sessions.
- Permission catalog (`modules/access/catalog.ts`, 51 keys covering all four modules) – routes check keys, never role names.
- 8 suggested role templates (Administrator, Production Planner, Production Supervisor, Production Operator, Material Controller, QC Inspector, QC Supervisor, Management). Grants applied once; admins own them afterwards. Administrator always holds every key.
- Guards: never grant permissions you don't hold, last-active-administrator, no self-deactivation, no self-demotion.
- Audit log: append-only (MySQL triggers block UPDATE/DELETE), written inside the same transaction as the change, secrets scrubbed, previous/next values as diffs, device id captured from `X-Device-Id`.
- Document number sequences (BOM, PJO, JO, MRS, WIP, IQC, OQC, LBL) with row locking; yearly sequences restart each year.
- CLIs: `db:seed` (reference data, idempotent), `bootstrap:admin` (first admin only, one-time password), `db:seed:dev` (dev-only role test accounts).
- 28 backend tests (auth, CSRF, lockout, idle expiry, RBAC, guards, audit immutability, numbering, logging redaction, production config rules).

Frontend (`web/`)
- Sign-in, forced and voluntary password change.
- App shell: left sidebar with the exact TBS module/submenu names, filtered by permission; breadcrumbs; dark mode; phone layout (drawer menu).
- Users (search, filters, paging, sorting, create/edit, roles, reset password, activate/deactivate), Roles & Permissions (template/custom roles, permission editor with review step), Audit Trail (filters, detail with previous/new values).
- Menu pages of later phases render a plain "Not built yet – Phase N" page (no fake screens).
- Shared components: `PageHeader`, `DataTable` (server paging/sorting), `Dialog`, `Field`, `ConfirmDialog`, toasts, empty/error/loading states; colour tokens with light/dark themes.

## Phase 2 delivered – BOM (Parent Code → Component Codes)

Structure: **Parent Code** (artwork, label description, artwork revision,
status) → many **Component Codes** (component / material code and description,
optional required quantity and unit, remarks, status).

- **Parent Code (Art No)** = customer code + that customer's own running number (`A012-00172`,
  user request 2026-12-22; before: `BOM-000001`). The Part Code of the finished good is the same
  code. User inputs: customer (Customer Master), artwork file, label description.
- **Artwork upload:** PDF, AI, EPS, SVG, PNG, JPG; drag and drop; streamed to
  disk with a size cap (`ARTWORK_MAX_MB`, default 50); file type checked from
  the file's own bytes (a renamed file is refused); SHA-256 stored. Preview:
  PNG / JPG / SVG thumbnails (server-side), PDF and PDF-based AI in the
  browser's PDF viewer, EPS / old AI as download only. SVG is served in a
  sandbox. Uploads are previewed with duplicate warnings before saving;
  unattached uploads are purged by `housekeeping` after 24 h.
- **Artwork revisions** (`Rev 01`, `Rev 02`…): a new revision only when the file
  content (checksum) or the label description really changes (whitespace-only
  edits and identical re-uploads are ignored). Previous files stay
  downloadable. "Restore" copies an old revision forward as a new one.
- **Component Codes** (`A012-00172-01`, `-02`…): added from the material list, several
  at once; description and unit filled from the material; never reused after
  removal. Same material twice in one BOM needs explicit confirmation
  (recorded in the audit). Removing = status REMOVED + new revision.
- **BOM component revisions:** every add / edit / remove / restore creates one
  new revision holding the full component list (snapshot with the material
  code and description as they were) plus the added / modified / removed
  diff. No-op edits create nothing. Artwork and component revisions are
  independent: changing one never changes the other.
- **Optimistic concurrency:** writes carry the revision the user saw; a stale
  write gets 409 "changed by someone else".
- **Immutability:** revision tables and component lines reject UPDATE / DELETE
  (DB triggers); Parent Codes and Component Codes reject DELETE (status only).
- **Production integration:** `GET /boms/:id/production-snapshot` returns the
  exact Parent Code, artwork revision id and component revision id a
  Production Job Order will store at release (inactive Parent Codes refused).
  The Production Usage tab lists jobs once Phase 3 exists; until then it says
  so plainly.
- **Material reference list** (BOM › Materials tab): code (immutable,
  upper-case), description, unit, category, remarks, status. Renaming a
  material doesn't rewrite saved BOM revisions. Inactive materials can't be
  added.
- **Permissions:** `bom.view`, `bom.create`, `bom.edit` (label description),
  `bom.status`, `bom.artwork.upload`, `bom.artwork.revise` (restore),
  `bom.son.add`, `bom.son.edit`, `bom.son.remove`, `bom.revision.manage`
  (restore component list), `bom.material.manage`.
- **Audit:** Parent Code created, artwork replaced, label description changed,
  artwork restored, Component Codes added / modified / removed, component revision
  restored, status changes, material changes — each with before / after
  values; shown on the Parent Code's History tab.
- Tests: 21 BOM tests (upload validation, revisions, duplicates, diffs,
  concurrency, immutability, permissions, snapshot).

**Phase 2 assumptions to confirm**
- Component Code format `<Parent Code>-NN` (system-generated). If TBS uses its own
  son item codes, tell us the format.
- Art No format `<customer code>-NNNNN`: five digits, counted per customer (`number_sequences`
  row `ART:<customer code>`). Older labels: `npm --workspace server run db:renumber-art-no`
  shows the new codes, `-- --apply` changes them; a label whose customer is not in the Customer
  Master keeps its code. Papers and barcodes printed before still show the old code.
- Materials are kept in a local reference list until we know whether they
  should come from TBS (question below).
- Parent Codes are deactivated, never deleted (even unused ones), so the
  numbering and audit stay continuous.

## Handheld shopfloor workflow delivered (Phase 3/4 slice)

Built from the "Revised handheld shopfloor workflow" brief. Decisions
confirmed by the business owner on 2026-11-20:
- **Work Order = TBS "Job Order"**: a Production Job Order (one Parent Code,
  customer reference, order quantity) is split into Job Orders. Each Job
  Order has its own barcode (its number), quantity and process route.
- **Handheld = installable web app** at `/hh` (Android Chrome, home-screen
  install). Works with keyboard-wedge scanners; camera scanning as fallback
  (needs HTTPS). Can be wrapped as an APK later if scanner SDK intents are
  needed.

Operating principle: Job Order = production reference, machine barcode =
which machine, signed-in user = operator, **Check In = START WORK, Check Out =
END WORK**. WIP barcodes are not required.

Planning
- **Process**, **Machine Category** (which processes it can do + qualified
  operators), **Machine** (immutable code = barcode; printable Code 128 + QR
  label; operational status separate from active/inactive), **Handheld
  devices** (registered on first use, can be pinned to a machine by a
  supervisor).
- **Production Job Order**: Parent Code picker; the current artwork and
  component revisions are re-snapshotted and frozen at release.
- **Job Order**: quantity limited to what's left on the PJO; route from a
  routine, chosen processes, or the Parent Code's Production Routine (copied,
  so later routine edits don't change it); release / hold / cancel; explicit
  **completion confirmation** (never automatic; reason required when short of
  target); printable traveller with barcode; production journey view.

Shopfloor
- **Routine Master** (ordered process steps), **Production Routine Master**
  (Parent Code → default routine).
- **Session engine** (`server/src/modules/shopfloor/session.service.ts`):
  Check In validates Job Order status, previous process (or authorised partial
  transfer), machine category supports the process, machine active and not in
  breakdown / maintenance / offline, no conflicting running session (machine
  or process, unless split authorised), operator qualified, quantity
  available, no pending machine change. Output entries and Check Out totals
  are checked against the authorised quantity; Check Out types Completed /
  Partial / Shift End / Machine Change / Machine Breakdown.
- **Quantities per route step**: target, authorised (= target, or the previous
  step's good output, + supervisor-authorised extra), good, reject,
  outstanding, available, taken by next process. Machine-level output (per
  session / output entry) is kept apart from process and Job Order totals and
  is never re-counted or moved on resume / machine change.
- **Breakdown**: ends the running session with the operator's latest totals,
  blocks the machine; maintenance start; release only with the confirmation
  that physical inspection and safety clearance were done (the system records
  it, it doesn't replace the factory procedure).
- **Machine change**: operators request, supervisors approve (requests by a
  user holding the approve permission apply at once); only the remaining
  quantity moves; history keeps previous machine output.
- **Idempotency**: every handheld write carries a client transaction id; a
  retry after a network drop returns the stored result. Writes use READ
  COMMITTED + row locks (machine → process) so simultaneous Check Ins can't
  both win.
- **Monitoring** (Machine Output Control): live machine board, output by
  machine / Job Order / process / operator, utilisation and breakdown downtime
  (working hours of the Shift Calendar), breakdown list with maintenance /
  release, machine change approvals. **WIP Check In/Check Out**: session
  history.
- Status families kept separate: machine (Available, Running, Idle,
  Breakdown, Maintenance, Offline), session (Running, Completed, Paused,
  Breakdown, Transferred, Closed), Job Order (Planned, Released, In Progress,
  Partially Completed, Completed, On Hold, Cancelled).
- Tests: `server/tests/shopfloor.test.ts` covers the 15 required scenarios
  plus planning rules (18 tests). Production outputs are append-only;
  sessions, breakdowns and machine changes are never deleted (DB triggers).

**Assumptions to confirm (handheld workflow)**
- One unit of measure per Job Order across all its processes (e.g. PCS). If
  printing is measured in metres and slitting in pieces, we need conversion
  rules (open question D).
- An operator may run sessions on several machines at once (not blocked).
- Operator authorisation is per machine category (qualified operators), not
  per individual machine.
- Badge login = the badge barcode is scanned into the username field, then the
  password. A badge-only (PIN) login needs a decision on PIN rules.
- Offline: no local drafts. A transaction that fails for lack of network stays
  on screen with "Retry (safe)"; nothing counts until the server confirms.
- Running time leaves out breaks, breakdowns and time outside the shifts (2026-12-08). Work outside a shift counts as overtime only when somebody checked in or out during it. Utilisation = running hours / working hours; calendar hours only without any shift.

## Product Master and Master Card delivered (2026-11-20)

Agreed design (interface demo approved): a **Product** is the label item the
customer orders and owns exactly one Parent Code; a **Master Card revision** is
the approved bundle production runs from: one specification + one artwork
revision + one BOM (component) revision + routing + tooling references.

- **Where:** BOM › Products tab (menu names stay TBS) and the product page
  `/bom/products/:id` with tabs Master Card, Specification, BOM, Orders, History.
- **Product** (`products`): product code (usually the ERP item code; upper-case,
  immutable), name, customer, customer part no., unit, Parent Code (unique),
  status (deactivate with a reason; never deleted).
- **Master Card** (`master_card_revisions`): one draft at a time, prefilled from
  the latest released revision, the Parent Code's current artwork + BOM
  revisions and its Production Routine. "Use latest artwork + BOM" pulls newer
  Parent Code revisions into the draft. Release needs label width, height,
  across, core, labels per roll, winding (positions 1–8) and a component list;
  the previous released revision becomes Superseded. Released / superseded
  revisions are frozen by database triggers; drafts can be discarded.
  Permissions `bom.product.manage` and `bom.mastercard.release`.
- **Production Job Orders:** for a Parent Code that belongs to a product, PJO
  create, edit and release freeze the product's released Master Card (its
  artwork and BOM revision ids plus `master_card_revision_id`); without a
  released card, or with an inactive product, the PJO is refused. Parent Codes
  without a product keep the earlier rule (current Parent Code revisions). The
  PJO page shows the Master Card revision, a product link and "newer Master
  Card released" when applicable.
- Tests: `server/tests/products.test.ts` (5 tests).

**Assumptions to confirm (Product / Master Card)**
- Every Parent Code that has a product must run from a released Master Card;
  Parent Codes without a product still work as before so existing orders and
  data are untouched.
- Dies and plates are free-text references on the Master Card until a tooling
  master exists.
- Spec fields beyond the six required ones are optional; which are mandatory
  for your factory can be tightened later.

## Phase 3 / 4 completion delivered (2026-11-20)

- **Colour Standard Master – waste + colour plan, step 6 of 8** (2026-12-14, user request): new last item of Master Data. A colour holds its L*a*b* target, measurement conditions (illuminant and observer required; mode, geometry, backing, instrument optional), the substrate it was measured on and an optional ΔE2000 tolerance. Changing any of these saves a new revision with a reason; earlier revisions can't be changed. "Check a reading" shows ΔE2000, the direction (lighter / darker, redder / greener, yellower / bluer) and within / above tolerance; the reading is not stored. New permissions `qc.colour.view` and `qc.colour.manage` (manage: Administrator, QC Supervisor). Not linked to the Master Card yet (step 7). **Assumptions to confirm:** (a) CIEDE2000 with kL = kC = kH = 1; (b) ΔE is rounded to 2 decimals before it is compared with the tolerance, and equal to the tolerance passes; (c) one tolerance per colour, whatever the machine; (d) QC supervisors maintain the standards; (e) customer is free text because there is no customer master; (f) a colour used on two substrates is two standards. No tolerance or standard is shipped; the demo seed has three clearly named demo colours.
- **Waste allowance in the MRS – waste + colour plan, step 5 of 8** (2026-12-14, user request): the Master Card's Process Detail takes setup waste (metres of full web) and running waste (%) per process, and the Material Spec says from which process a part is used. Material need = net (QPA × labels) + setup + running, calculated on the server with its formula and shown on the Master Card (Material needed), in New Production Job Order and on the MRS; the new MRS form starts at the need less what is already requested and the planner may change it. The calculation is kept on the MRS line and can be added to the printed MRS (column "Calculated need"). No figures are shipped, and a card without an allowance gives the same quantities as before; released cards and the orders on them don't change. A card can't be released when its allowance can't be calculated (step not in the routine, web width or feed length missing). Job Orders in rolls, metres, m² or kg are now turned into labels first (before, the number was used as labels); other units get no calculation. Assumptions to confirm: running % is of the net quantity and the processes' percentages are added, not compounded; setup is needed once per Job Order; web parts are wasted from the first process unless a later one is chosen, ink / cores / cartons get no allowance until a process is chosen; a Job Order with its own route still uses the card's allowance; a BOM quantity used as QPA is taken as per label, is marked to check, and is not filled in on the MRS form. Not covered: allowance per machine or order size, rounding up to whole rolls, comparing actual waste with the allowance. Tests: `server/tests/waste-allowance.test.ts`.
- **Waste by type and cause – waste + colour plan, step 2 of 8** (2026-12-14, user request): output, Check Out and breakdown on the handheld record waste lines instead of one reject number: setup, running, splice, roll end (rejects) and matrix, trim (planned, not rejects). Running waste needs a defect from the Defect Master (new "Used in production" option; existing defects copy their OQC setting); if no production defect exists a note is required instead, so production never stops. Waste can be entered in the Job Order's unit, metres or kg; converted pieces are rounded up and the working is stored. A reject without a cause is refused. The Job Order's Production journey lists each session's waste; older rejects show "cause not recorded". New append-only table `production_waste`. Assumptions to confirm: the six types; a defect is optional for setup / splice / roll end because the type is the cause; metres are the full web, so after slitting waste must be entered in pieces. Not linked to Scrap Bad Material (material store movement). Tests: `server/tests/waste.test.ts`.
- **Reject limits – waste + colour plan, step 4 of 8** (2026-12-14, user request): two optional percentages per process (Master Data › Process): warn above, and supervisor approval above. No figures are shipped; the factory sets them. Output and waste are always recorded. Above the approval limit no new Check In is accepted on that process or the next one, and the Job Order can't be completed, until a supervisor approves up to a percentage with a reason (Job Order › Process route); passing that percentage holds it again, and a correction that brings the reject down lifts it. Shown on the handheld after each entry and on the machine screen, on the Job Order and as dashboard alerts. New permission `shopfloor.reject.approve` (Administrator and Production Supervisor templates), new append-only table `reject_approvals`. Assumptions to confirm: reject % = reject ÷ the larger of the Job Order target and good + reject while the process is open (so set-up waste before the first good label is no false alarm), and ÷ (good + reject) once completed; set-up, running, splice and roll-end waste count, planned matrix / trim don't; a changed limit applies to open Job Orders at once; supervisors may approve their own jobs. Not covered: a running session isn't stopped by the system, approval from the handheld, limits per product or machine. Tests: `server/tests/reject-limit.test.ts`.
- **Output corrections – waste + colour plan, step 3 of 8** (2026-12-14, user request): a supervisor corrects a recorded output entry (good quantity, waste lines) from the Job Order's Production journey, with a reason. The entry is kept; a reversing row and a row with the right figures are added (only the reversal when the entry is cancelled). New permission `shopfloor.output.correct` (Administrator and Production Supervisor templates), new append-only table `production_corrections`. Refused when the next process already used the quantity, when it was already offered to OQC, above the authorised quantity, or when the Job Order is completed or cancelled. Allowed on a completed process and while the session still runs; the operator's open Check Out or breakdown screen is then refused until reopened. Assumptions to confirm: corrections count on the day the output was produced, not the day it was corrected, so an earlier day's report can change; a supervisor may correct their own entries; no time limit while the Job Order is open. Not covered: a session without any output entry (nothing to correct), corrections of material movements, corrections on the handheld. Tests: `server/tests/correction.test.ts`.
- **Unit conversion – waste + colour plan, step 1 of 8** (2026-12-14, user request): labels ↔ web metres ↔ m² ↔ finished rolls ↔ kg from the Master Card (feed length, actual UPS, labels per roll) and the web part's width and gsm, each with its formula. Shown on the Master Card (Material Spec) and the Job Order (Unit conversion tab, using the order's frozen card). Display only: no stored quantity or rule changed yet. Next steps: waste by type and reason, output correction, reject limits, waste allowance in the MRS, Colour Standard Master, colour spec on the Master Card, customer colour approval. Assumptions to confirm: metres are the full web before slitting; rolls are finished rolls; gsm in Part Master is the total of face, adhesive and liner; width and gsm are read live from Part Master, not frozen with the card. Tests: `server/tests/conversion.test.ts`.
- **Workflow audit – cancellation and closure** (2026-11-24): (1) cancelling a Job Order or order now cancels its MRS that never moved material (before, they stayed Open forever and counted as waiting for material); an MRS with material out stays open so it can be returned, and the dashboard shows "Material out on a cancelled job" until it is; (2) cancelling an order cancels and audits each Job Order (before: one bulk update, no Job Order audit, MRS untouched); (3) order completion is blocked while finished output is still in OQC (in inspection / on hold), and warns for rework not yet reinspected; (4) MRS list filter `activeJob=1` (live Job Orders), used by the dashboard. Open decisions: Check In before material is issued (currently allowed, dashboard alert only); whether OQC is mandatory before an order can close (currently not); material variance vs the Master Card QPA at closure (not computed yet).
- **Operational dashboard** (2026-11-24, user request): the "All modules" shortcuts are gone (sidebar unchanged). Filters: period (today / 7 / 30 days) and process. KPIs (active orders, Job Orders ready / in progress / completed in the period / overdue, MRS waiting, active WIP steps, QC lots pending) open the matching filtered lists. Sections: alerts & pending actions (breakdowns, overdue or soon-due Job Orders not started, orders without Job Orders, production running without full material, failed lots on hold, pending machine changes, sessions open since a previous day, Job Orders with every step done but not confirmed), production progress by unit, production schedule (sortable), machines with current session / operator / last output / breakdown, good output per day, WIP (running / waiting / paused), material movements, IQC / OQC results for the period, recent activity, and "My work" for operators. Audit fixes: plant-day comparison of required dates (was off by a day in UTC+8); Job Order / PJO / MRS status filters validated (an invalid value used to be a server error). Not available as data (so not shown): pending additional-issue requests (additional issue is a direct transaction), WMS stock availability (Location Qty is manual).
- **Document templates + dashboard polish** (2026-11-24, user request): System › **Document Templates** lets users design every printed document – Production Job Order, Job Order traveller, Material Requisition Sheet, Master Card, IQC and OQC reports – with a live preview: paper size / orientation / margins / text size / colour, header (company letterhead with logo, title, subtitle, document no., date, barcode, every page or first page only), content sections (show / hide, order, titles, table columns and their order), notes / declaration, up to 4 signature boxes and a three-part footer with fill-ins and page x of y. Each detail page has **Print** (any printer or Save as PDF) and **Download PDF**; the template is chosen per print (default preselected). Tables `document_templates` (one default per document, audited) and `document_settings` (letterhead); permission `system.documents.manage`. The **Dashboard** now shows live figures from transactions (orders overdue / due, Job Orders running / on hold, machines, breakdowns, MRS to issue, IQC / OQC lots), a "Needs attention" list, orders by required date, good output for 7 days, machine status and 30-day first-pass rates, a quick find across PJO / Job Order / MRS / Parent Code / Master Card / part / inspection, and compact guided flows and module links. Covered by `server/tests/documents.test.ts`.
- **Stock left to the WMS** (2026-12-16, user request "anything WMS can go, keep what MES takes"): removed Part Master Location Qty (quantity per warehouse / location / shelf / lot, DO hold), reorder level / qty and max qty, the IQC "store into Location Qty" step (desktop and handheld) and the in-stock lot suggestions on the issue screen. Kept for MES: MRS issue / return / reject / scrap to a Job Order, IQC hold and release (`requireIqc`), Roll Tracking, ink batches, shipping labels, and the Warehouse Master as a list of places for dies, print tools, ink and rolls. The database tables and columns stay (no data deleted), unused.
- **Supporting master data** (2026-12-15, user request "master data not enough for the whole process"): Master Data gains **Unit of Measure** (was a hard-coded list – open question D; units are now maintained by the factory, validated on parts, Component Codes, conversions and PJOs), **Customer Master** (Master Card customer code suggests from it; released cards put the customer's name on the part, so shipping labels print it), **End User Master** (user request: end users of the labelled products, optionally under a customer, with industry and label requirements; the Master Card "End user" field suggests from it), **Supplier Master** (Part Master, Die Cut Master and IQC receiving suggest suppliers; free text still accepted for old / one-off names) and **Warehouse Master** with storage locations (Location Qty, IQC store step and the handheld store screen choose from it; the server refuses unknown or inactive places; existing Location Qty places were backfilled). Maintained with `bom.material.manage`; visible to anyone who uses the pickers. Not built here because other branches already carry them: Shift Calendar and Print Tooling (plates). *Assumptions:* the PJO "customer reference" stays the customer's PO text (not a customer link); customer / supplier fields are not forced to the master until the factory confirms every name is in it.
- **Forms linked to master data** (2026-12-16, user request "check every form that can pull from master data"): customer fields on Customer Approval, Colour Standard, NCR and Sample Request suggest from the Customer Master (Sample fills it from the chosen label); ink batch and NCR units are chosen from the Unit of Measure master and checked by the server, IQC units too; die, print tool, ink batch and roll locations are chosen from the Warehouse Master as WAREHOUSE/LOCATION (values typed earlier stay until changed); handheld IQC and Print Tooling suppliers suggest from the Supplier Master; every free-text customer / supplier / end user field warns when the text is not in its master (still accepted – the masters suggest, they do not enforce, as before); the Die Cut Code is a search over the whole Die Cut Master instead of the first 100 dies; the shift handover Area is a process. Breakdown reasons moved from a fixed list in code to the Reason Code master (category Breakdown; the six old reasons are inserted by db:seed); new categories Machine change and Job Order hold are optional picks next to the written reason. **Assumption:** whether customer / supplier names must come from the master is not decided, so they only warn; enforcing it would be a setting.
- **Complete onboarding + handheld Quality** (2026-11-24, user request): the sidebar highlights only the most specific menu item (Master Card no longer lights up Bill of Material). **Product onboarding** now captures every field each record needs: Artwork → Component Codes (BOM qty + Manual QPA) → Part (code, NMI No., UOM, source, category / group, specification, cartons per pallet) → Customer (Master Card header + full AFRF-CS with the printing-direction picker) → Label (label, print & finishing, delivery, tooling) → Material & process (die + Die Cut Spec, routing + Process Detail per step: machine category, default machine, setup, output / press, no. of print, speed) → Review → Done. The part's engineering data (label W × H, pcs per roll, rolls per pack) is copied from the card. **Handheld Quality** runs in handheld format (`handheld-quality.tsx`): `/hh/qc/iqc` (scan part → lot → Check In → Pass/Fail and measure tiles, defect counters, reject qty → Check Out → PASS/FAIL + disposition → store into a location → done) and `/hh/qc/oqc` (offer a Job Order by scan / list, or open a waiting lot → inspect → decide). Handheld functions never open desktop pages.
- **More journeys + handheld modules** (2026-11-24): **IQC receiving** (`/qc/iqc-check-in-out/receive`: Lot → Check In → Inspect → Check Out → Decide/disposition → Store into Location Qty → Done), **Issue material** (`/planning/material-requisition-sheet/issue`: pick MRS → qty + lot per line, lots suggested from Location Qty → Done), **Finish order** (`/planning/production-job-order/:id/finish`: Job Orders → OQC → labels → close, each step green from live data), **New part** (`/master-data/part-master/new`: Type → General → Technical (by category kind) → Shipping & IQC → Review → Done). Handheld home is modules first (Production blue, Material amber, Quality green) with functions inside each module and a coloured module band on every screen (`handheld-home.tsx`).
- **Guided journeys** (2026-11-24, user request): a reusable step bar (`components/journey.tsx`) shows each create flow from start to end. **New Production Job Order** (`/planning/production-job-order/new`): Product → Order → Job Orders (split, route from the Master Card) → Material (MRS per Job Order = Master Card QPA × quantity, rounded up) → Review (release order / Job Orders / raise MRS, or keep draft) → Done (what was created + next steps on the floor). **Product onboarding** (`/bom/new-product`, from BOM › Master Card › New Master Card and Bill of Material › New product): Artwork (new Parent Code or one without a part) → Component Codes → finished-good part → Master Card essentials (customer, size, across, core, labels per roll, printing direction, die, routing) → Review (release when complete) → Done. Records are created through the normal APIs in order; a failure part-way lists what was created. Covered by `server/tests/onboarding-flow.test.ts`.
- **Menu clean-up** (2026-11-24, user request – no two menu items open the same page): BOM module = Bill of Material + Master Card (own list and page; the Parent Code page links to it). MRS Additional Issued, MRS Return, MRS Reject and Scrap Bad Material are one menu item, Planning › Material Movement, with the four as tabs (visible with any of their permissions; old URLs redirect). Production Order Complete Utility left the menu (orders complete from the PJO page; its check page stays). The Master Card draft form is split into six steps with error markers and a sticky Save / Next bar.
- **Master Card format** (2026-12-22, user request "follow this format only"): the card has only the entries of the customer's card. Header: NMI No., part code, art no., measurement (H x W), customer part code, customer code, end user, prepared by, approved by. AFRF-CS: material, packing instruction, form, color, supplier code, detail, remark, printing direction, special instruction. Material Spec: BOM detail (material, Manual QPA) and Die Cut Spec (die cut code, sample count – 300 on a new card – feed length, feed UPS, QPA, actual UPS). Process Detail: routine code, process, and per step machine category, default machine, setup time, output per press, no. of print, speed time, speed UOM; Printing Machine (up to three machines, no. of print, setup time, output per press, speed). Measurement, customer code, end user and printing direction are required to release. Taken off: label shape, corner radius, across, gaps, core, max roll diameter, print method, colours and colour standards, varnish, finishing, die / plate reference, customer requirements, printing direction remark, waste allowance per process, "used from process", per-part width / length / height, material need and unit conversion panels. Released cards keep what they had; a new draft starts without it. Pcs per roll and rolls per pack are entered in Part Master and frozen with the card, because core and carton QPA, roll conversion and shipping labels need them. **To confirm:** (1) where the waste allowance is kept now – without it the MRS suggests QPA × quantity only; (2) whether customer colour approval and ΔE targets need the colour standards again – a card without colours has none; (3) whether auto schedule should prefer the card's default machine – today it does not.
- **Master Card laid out as the customer's screens** (2026-12-23, user request "follow exactly" with three screens): header always on top, tabs AFRF-CS / Material Spec - Engineering / Process Detail - Engineering, same entries, names, order and places in the page, the draft form and New Master Card. End User and Supplier Code are chosen from their masters (an older value stays until changed). BOM Detail is a table with width, length and height / diameter shown from Part Master, a Material search that adds a Component Code to the Parent Code and takes it into the draft, and a Manual QPA tick per material. Component Code keeps its name (user decision 2026-12-15; the screen says Son Code). **To confirm:** (1) the lists behind Packing Instruction, Form and Speed UOM (drop-downs on the screens; typed here); (2) NMI No and Customer Part Code have a star on the screens, but the approved card shown has no Customer Part Code, so neither stops a release; (3) what the unnamed box beside Art No is for (left out).
- **One way to make a Master Card** (2026-12-22, user request: it kept sending people back to Part Master): New Master Card (`/bom/new-product`) makes the finished-good part itself; a Parent Code without a card has Create Master Card, which opens it with that Parent Code (`?parent=`). Part Master no longer creates finished goods (old `?new=fg` links go to New Master Card), and the Master Card page has no link to Part Master. If creating stops part-way, Correct and carry on keeps what was typed and uses what was saved.
- **Product Master** (2026-12-23, user request): replaces Part Master; Material Codes for the WMS, Raw Material and Finished Goods. Assumed: a finished good's Material Code is optional and typed (its numbering is not confirmed). NMI No. removed from the whole system.
- **NMI No. on the Master Card only** (superseded 2026-12-23) (2026-12-22, user decision to hide it, then the Master Card format that lists it): a TBS reference number whose meaning is not confirmed and that no rule uses. Entered, shown and printed on the Master Card; removed from Part Master, lists and search; the `materials.nmi_no` column and saved numbers stay (the API still accepts it). To ask the client: what NMI stands for, who issues it, does anyone still search or print by it.
- **Part Master and Master Card per TBS** (2026-11-24, user confirmed): Part Master holds every item (raw material, packaging, finished good) with the TBS sections – General (part code, Artwork No., description, specification, group, category, UOM, source, NMI No., revision no. / date revised raised automatically by technical changes, ID / date update), Engineering (pcs per roll / sheet, roll / pcs per pack, carton per pallet, material type, H × W × L, decision cost, tariff code), Shipping (reorder level / qty, max qty, lead time, over-receive tolerance, custom code, obsolete + date + by, Require IQC, control point), UOM Conversion, Others (image, remark) and Location Qty (warehouse, location, shelf, lot, DO hold qty, qty). Stock fields are keyed in by hand until the WMS / sales / purchase integration (user decision). The former Product is now the finished-good part: its Artwork No. (Parent Code) carries the Master Card, shown as a tab of the Parent Code page. NMI No. is the same on the part and the card. Master Card sections: header (NMI, part code, artwork no., H × W, customer code, customer part code, end user, prepared / approved by), AFRF-CS, Material Spec (BOM detail with width / length / height / Manual QPA, Die Cut Spec with die code, feed length, sample count, feed / actual UPS) and Process Detail (per routine step: machine category, default machine, setup, output per press, no. of print, speed + UOM; printing machine list). **QPA is calculated and the formula is shown in the UI** (user request, to check with the client): m² parts = width × feed length ÷ actual UPS ÷ 1,000,000; m parts = feed length ÷ actual UPS ÷ 1,000; cores = 1 ÷ labels per roll; packaging = 1 ÷ (labels per roll × rolls per carton); other units = BOM quantity; Manual QPA overrides; no waste allowance yet. Release needs a QPA for every Component Code. Released cards copy customer code / part code to the part's card holder (used by labels).
- **Part and die masters** (2026-11-23, user request): Part Master = the former Material list (same `materials` table, so Component Codes and the MRS keep working) with Part Category (code, name, kind) and Part Group (inside one category) masters, and optional label-industry specs: stock form, width mm, roll length m, thickness µm, gsm, face / finish, adhesive, liner, core ID mm, colour / Pantone, ink-varnish-ribbon-plate system, supplier + supplier part no., shelf life days, certifications. Which specs show depends on the category kind (assumption, configurable in `PART_KIND_FIELDS`). The old free-text material category was migrated into Part Category rows (kind Other). Die Cut Master: die no., type (rotary solid / flexible / flatbed), cut (kiss / through / perforation), shape, label width × height, corner radius, across × around, gaps, gear teeth + repeat (1/8" circular pitch = 3.175 mm per tooth; repeat derived from the teeth when not given; labels around must fit the repeat; rotary dies need teeth or repeat), condition, location, supplier; retired with a reason, never deleted. No stock, cost or die-impression counting. Not yet linked: Master Card ↔ die (follow-up).
- **Module merges** (2026-11-23, user approved): (1) Production Routine Master retired — the routine is set only on the Master Card; a new Job Order with no route given uses the routine on its PJO's frozen Master Card (Parent Codes without a product pick a routine or processes). The `production_routines` table is kept, unused. (2) Orders are completed from the Production Job Order detail page (Completion card: checks, override, note); the Production Order Complete Utility menu opens the In Progress orders, and its check page stays at `/planning/production-order-complete-utility/:id`. (3) BOM page: one Parent Code list with the owning product and Master Card status (filter with / without product, search by product or customer); the Products tab is gone. (4) MRS Additional Issued, MRS Return, MRS Reject and Scrap Bad Material are tabs of one Material Movement register (shared search and date range, plus "All movements").
- **Master Data module** (2026-11-23, user request): Material (moved from the BOM page tab), Process, Machine Category, Machine (+ handheld devices), Routine Master, Production Routine Master, Reason Code (new page; replaces the Reasons tab on MRS Additional Issued / MRS Reject / Scrap Bad Material) and Defect Master (Phase 5) are grouped under one menu. TBS menu names unchanged; old URLs redirect.
- **Pre-Plan**: removed on 2026-11-23 at the user's request. Jobs go straight from the Production Job Order to Daily Job Information. The `schedule_entries` table stays in the database (unused) so no history is lost.
- **Daily Job Information removed** (2026-12-24, user request): it repeated the tabs of the Production Job Order list. In Progress now shows the current step and machine, steps done, output today per step and running / paused / on hold; the new tab To finish holds orders whose job is done but that are not closed; To finish and Completed filter by the day the job was completed. The permission `planning.daily.view` is retired; every standard role that had it also has `planning.pjo.view`.
- **Daily Job Information** (superseded 2026-12-24): Job Orders pulled straight from released Production Job Orders, in three sections. Planned: Job Order of a released PJO with no production session yet (planned date, late / today flag, material readiness). In Progress: has a session and is not completed (current step and machine, steps done, output recorded on the selected day, running / paused / on hold). Completed: Job Orders confirmed complete on the selected day (finished vs ordered). The Production Job Order list uses the same three sections: Planned = draft, or released with no production yet; In Progress = released with production started; Completed = closed or cancelled.
- **Material Requisition Sheet** (`material_requisitions` + `mrs_lines`): per Job Order; lines only from the BOM revision frozen on its released PJO; the planner enters the requested quantity (BOM quantity basis not confirmed). Statuses Open → Partly issued → Issued, Closed (by order completion), Cancelled (only before any movement, reason required).
- **Material movements** (`material_transactions`, append-only triggers, own number per type: ISS, MAI, MRR, MRJ, SCR): issue limited to the requested quantity; **MRS Additional Issued** only after the request is fully issued, reason required; **MRS Return**, **MRS Reject** (reason) and **Scrap Bad Material** (reason, optional machine and process of that Job Order) never exceed what is still out on the line. Issue refused while the Job Order is on hold. Every movement carries a client transaction id: a retried scan returns the stored result instead of counting twice. Running totals on the MRS line are updated in the same transaction.
- **Reason codes** (`reason_codes`, per movement type, code immutable, deactivate only): maintained on the Reasons tab of each register; none are shipped (new permission `planning.reason.manage`).
- **Production Order Complete Utility**: closes a released PJO. Blockers: Job Orders not completed / cancelled, running sessions, no completed Job Order. Warnings: output short of the order quantity, MRS not (fully) issued; completing with warnings needs `planning.completion.override` and a reason. Completion closes the order's open MRS (no more material moves) and is audited.
- Tests: `server/tests/planning-material.test.ts` (8 tests).

**Assumptions to confirm (Phase 3 / 4 completion)**
- Additional issue needs no separate approval step: holding `planning.mrs.additional` is the authority, and the reason is recorded. If the factory wants request → approve, it can be added.
- Return / reject / scrap are recorded against an MRS line (material that was issued). Scrap of material that was never issued is not supported.
- Actual consumption per roll is not recorded; "net to production" = issued + additional − returned − rejected − scrapped.
- Material movements are desktop screens; handheld scanning screens for issue / return can follow once scanner use at the store is confirmed.
- Corrections of a wrong movement: not built yet (append-only means a reversing movement type is needed).
- Auto schedule and supervisor authorisations (2026-12-08): with partial transfer the next step is planned from the previous step's first output (no minimum transfer quantity is defined) and ends no earlier than it. With split production at most one machine is added, when that finishes the step earlier. Extra authorised quantity is allowed but not planned.
- Delivery on time (2026-12-08): the required date means ready by the end of that day. QC and packing time is one figure for all jobs, entered in Auto schedule (default 0 h); transport is not included. One die record = one physical die; an authorised split assumes a second one. Priority goes before the required date. A broken machine is planned from the repair time maintenance enters; without one, or once it has passed, it is not used until released (maintenance / offline set by hand has no such time). A step must be out of material risk 24 h before it starts; 15 minutes behind the plan counts as behind.

## Printing floor control delivered (2026-12-14)

Chosen from a 21-module feature list for coloured label printing: what was
missing and can work without another system.

- **Machine stops** (handheld, Machine Output Control › Stops): reason-coded,
  while the job stays checked in.
- **In-process inspection**: first article and checks on the running machine,
  with ΔE readings; optional per process as a condition for good output.
- **NCR / CAPA**, including customer complaints.
- **Machine maintenance**: plans and work orders.
- **Print Tooling Master**: plates, cylinders, screens, anilox rollers, with the
  pre-press check and their state on the Job Order page.
- **Ink batches**: components and lots, readings, issue / return / scrap, balance.
- **Reports** (nine, with CSV) and **Traceability**.

Assumptions to confirm:

- A stop doesn't change the machine status, the schedule or the utilisation on
  Machine Output Control; the Machine performance report shows running time
  without stops. No reason codes are shipped.
- A first article belongs to one route step on one machine and stays valid for
  later sessions there; the latest one decides. Off for every process until
  switched on. A breakdown report is never refused for it.
- A print tool that doesn't fit the Job Order's artwork is shown, not blocked.
- An ink batch is refused when expired or when its latest reading is above the
  tolerance; without a reading it only warns. Ink batches don't change the MRS.
- A maintenance plan is repeated by days, counted from the day it was finished,
  and optionally also by running hours (whichever comes first; see below).
- An NCR never changes a lot or a Job Order. Who may close it is the permission
  `qc.ncr.close` (QC Supervisor).
- MTBF = running hours ÷ breakdowns reported in the period.

## Print production follow-up delivered (2026-12-14)

The items left over from the printing floor control list that need no other system:

- **Colours on the Master Card** (waste + colour plan, steps 7 and 8): the
  Label & delivery step lists the colours in print order with their colour
  standard, anilox and remark (`spec.colourSpec`). Release freezes the standard
  **revision** of each colour; a retired standard blocks the release. In-process
  inspection offers the job's card colours as readings.
- **Customer Approval** (Master Card › Customer Approval): digital / physical
  proof of an artwork revision, or a colour standard revision, sent to the
  customer; the answer (approved / rejected, by whom, when, reference) is
  recorded once. The system doesn't send files or e-mails.
- **Set-up sheets**: an inspection template of type set-up sheet, chosen on the
  process; the operator fills it in on the handheld, next to the values of the
  last time the same label ran on that machine. Set-up records on the Job Order page.
- **Shift Handover** (Shopfloor): notes plus a snapshot of running jobs and
  machines that are down, received by somebody of the next shift.
- **Roll Tracking** (Shopfloor): name the rolls a process made, move, hold,
  split, join and use them; roll label type ROLL; rolls in Traceability.
- **Print tool life**: expected impressions and impressions recorded (typed in).
- **Maintenance by running hours**, **OEE report**, **ink formulas** (shares
  in %, quantities for a batch size worked out on the server).

Assumptions to confirm:

- Customer approval blocks a release only when "Customer must approve before
  release" is on for that label (off by default); the gaps are always shown.
  The latest answer per artwork or colour revision counts; a new revision needs
  a new approval.
- A set-up sheet never blocks production; a measurement without min / max is
  only recorded. "Last time" = the latest record of the same Parent Code on the
  same machine.
- A handover is received by another person than the one who gave it; it is not
  required before Check In.
- Rolls name recorded good output only; they never change output, WIP or
  material. All rolls of a step together can't exceed its good output. A split
  may leave a remainder, with a reason.
- A tool over its expected life is pointed out (warning at 90%), not blocked.
  Impressions are typed in until the press counter can be read.
- Running hours = Check In to Check Out of sessions on the machine since the
  last finished service (`hours_from`), breaks and breakdowns not removed.
- OEE: planned time = working hours of the Shift Calendar; availability =
  running ÷ planned; performance = (good + reject) at the machine's rated speed
  ÷ running; quality = good ÷ (good + reject). Blank when a speed or unit
  conversion is missing. No planning efficiency factor.
- An ink formula's shares add up to exactly 100%; a batch keeps what was weighed.

Not built, waiting for a decision or another system: stock, reservation,
receiving, reconciliation, expiry, substitutes, pallet / finished goods
handover and packing list (WMS); ERP, RFID and machine connections (press
counters, spectrophotometers); e-mail notifications and scheduled reports;
Excel / PDF report export (CSV opens in Excel); customer, operator and unit
masters; a Pantone / CMYK library (licensed data); multi-level BOM, routing
revisions and approval; weekly / monthly plan with a drag Gantt; spare part
stock; pre-press step-and-repeat and plate mounting.

## Sample management delivered (2026-12-15)

User request: a sample module (pasted list of 10 sections). Built as phase 1 and 2
on top of the Master Card, Job Order and QC, not as a second production system:

- **Sample Request** (menu Sample): who asks (customer / internal), why (new product,
  artwork revision, colour matching, material change, RFID, other), sample type
  (artwork, colour proof, material, printing, finishing, die-cut, adhesive,
  pre-production, RFID functional, RFID encoding), label, quantity, required date,
  requirements. Accepted or declined once (`sample.approve`), or cancelled.
- **Rounds** (development, revision management): one Master Card revision per round. A
  complete draft is frozen for the sample (card status SAMPLE); a sample or released
  revision is used as it is. The round makes a released sample order (PJO kind SAMPLE)
  and Job Order with the card's route: production, waste, set-up, in-process inspection
  and OQC are recorded there as usual. A failed or rejected round needs a new round,
  usually on a new revision; the history keeps every round.
- **Internal approval** (pass / fail with a note), **dispatch** (quantity, courier,
  tracking), **receipt** by the customer, **customer answer** with an evaluation per
  aspect (artwork, colour, material, printing, die cut, finishing, adhesive, RFID).
- **Golden sample** = the approved round. It closes the request, and the card's
  artwork and colours count as approved by the customer (Customer Approval rows).
  "Approved sample needed before release" per label blocks a release without one;
  the frozen revision is then released exactly as it was sampled (= mass production
  authorisation).
- Notifications: request to accept, finished sample to pass or fail, sample to send.

Assumptions to confirm:

- QC Supervisor accepts requests and passes samples (`sample.approve`); Production
  Planner registers, makes rounds, sends and records the answer (`sample.manage`).
- A draft must pass the release checks (except the customer's answers) before it can
  be frozen for a sample.
- A sample Job Order is normal production: it uses machines, the schedule, MRS,
  dashboards and reports like any other.
- An internal request is approved by the internal pass; nothing is sent.
- Samples made = good output of the last route step; up to that many can be sent.
- The customer answer can't be changed; a new opinion needs a new round.
- An approved sample counts for the customer approval of the card's artwork and
  colours; a rejected one records nothing in Customer Approval.
- Rounds and requests are never deleted.

Not built yet: sample inventory (storage location, barcode, issue / return,
retention period, disposal), packing list, delivery tracking with the courier,
sample reports (lead time, pending, rejection, feedback; the Job Order reports
already include sample Job Orders), RFID inlay / encoding / readability tests
(need reader and encoder hardware, and the chip and EPC scheme on the Master Card),
customer master.

### Customer artwork, who confirms, colour variants (2026-12-16)

User's flow: the customer gives a draft artwork or a sample → production reproduces
it → sales (only when the customer leaves it to them) or the customer (photo, sample
card with colour variations, signature) confirms → then the sales order.

- **Files** on a request (customer's draft artwork, customer's sample, other) and on
  a round (evidence of the answer). Kept once, never changed or removed
  (`sample_files`, append-only). Anybody who may see samples may open them.
- **Set up label** (request without a label): our artwork → new Parent Code, the
  finished-good part (Artwork No. = Parent Code, unit = the request's unit), its first
  Master Card draft (customer code filled in when the customer name or code is in the
  Customer Master), linked to the request. Needs `sample.manage`, `bom.create` and
  `bom.material.manage`.
- **Who confirmed:** customer (name required) or sales for the customer – only for a
  customer marked "Sales may confirm samples" in the Customer Master (user confirmed
  2026-12-16); the sales person (a user who may manage samples) is required, a note is
  optional. Evidence files optional (user confirmed).
- **Variants on one Job Order** (user confirmed): the sample card with its colour
  variations is printed in the round's one Job Order; the round says how many are
  printed (planned, usually 3, suggested for colour samples), not enforced.
- **Colour variants** per round (A, B, C … as on the sample card; L*a*b* per colour of
  the round's card; ΔE00 to the frozen colour standard revision shown). Added only
  while the round is open, never changed. A round with variants is approved with the
  chosen one; its colours become new revisions of the colour standards (same
  measurement conditions and tolerance, source "Sample … variant …"; none when the
  target is equal). The Customer Approval of the colour is for that new revision.

Decided (user, 2026-12-16):
- The approved sample stays the golden sample of its frozen revision, which still
  names the old colour revisions. A new draft takes the new colour targets when it is
  frozen or released; it needs a new sample only when the customer asks for one
  ("Approved sample needed before release" on the label, as before).
- The sales order itself stays outside the system (no sales module in scope).

## End-user review fixes (2026-12-17, critical items)

From walking every flow as a label-plant user. Assumptions are marked; all are
switches or values a person sets, none is shipped.

- **Reports:** the Job Order report and traceability show the customer's name and
  the customer ref. (PO) in separate columns. Utilisation / OEE availability =
  running ÷ (shift working hours ∪ the time the machine really ran), so overtime
  never gives more than 100%; a session open more than a day is flagged in "Check".
- **Lookups:** text typed in a lookup but not picked is never saved silently: Enter
  or leaving the field picks the exact match; otherwise the form refuses to save.
- **Lots at issue (`checkIssueLot()`):** a lot IQC holds, failed, rejected or
  returned is never issued (any part). A lot IQC never saw: refused for Require-IQC
  parts, issued with a warning for the others. The issue forms suggest the lots that
  passed IQC. *Assumption:* the Part Master wizard ticks Require IQC by default for
  raw material and packaging (untick when not needed).
- **Check In without material (`materialWarnings()`):** no MRS / lines not issued =
  a warning on the handheld and the Check In result, never a block (material may
  come from the line side). *Changed 2026-12-24 (user decision):* before the first Check In
  every material on the MRS needs at least one lot issued (`issueFirstBlocker()`); the rest
  of the quantity stays a warning.
- **Checks against the Master Card (`withCardTargets()`, qc/checks.ts):** a
  measurement may take its target from a card field (label width, height, gaps,
  core, roll diameter, labels per roll) with − / + tolerances; limits come from the
  card frozen on the job (IPQC, set-up sheet, copied at OQC Check In). No card value
  = recorded without pass / fail.
- **Accept number:** IQC / OQC templates may set an accept number (reject qty that
  still passes), copied to the inspection at Check In. None = any reject fails, as
  before. A reinspection after rework takes the quantity that came back.
- **Colour targets:** colour readings of a job are judged on the revision frozen on
  its card, ink batches on the revision they were mixed to. A released card on an
  older colour revision than one the customer approved later shows "Master Card on
  an old colour" (release a new card revision); nothing changes by itself.

Follow-up (same day, clear defects from the review list, no new business rules):
scanning a Job Order on the handheld picks the MRS of exactly that number (not
the other Job Orders of a PJO with the same digits); a typed figure replaces a
prefilled 0; a scan on a machine already running answers MACHINE_BUSY like Check
In; the new MRS picker lists only Job Orders that can still take material; the
MRS suggestion is rounded **up** to the decimals of its unit in the UoM Master
(0.4 core -> 1); the Job Order completion note shows as required when output is
short and the server message appears under it; shipping labels list by lot and
carton (1/2 before 2/2) and the trace range leaves void labels out; global search
also finds sample requests, NCR, rolls, ink batches and machines (exact number
first); old wording (Location Qty, IQC store, Father code in history) replaced.

**Decisions taken for the user (2026-12-17, "decide for me and proceed").** Each is a
default the factory can change; none blocks production unless stated.

- **Roles:** hold / release hold is its own key `planning.jo.hold` (Planner, Production
  Supervisor, QC Supervisor), no longer tied to release. Accepting a sample request is
  `sample.accept` (new role template **Sales / Customer Service**, and QC Supervisor);
  judging the sample stays `sample.approve` (QC). Dev account `dev.sales`.
- **Sample:** a round's Job Order gets its MRS at once from the Master Card calculation
  (lines that can't be worked out are left out; none = no MRS). Internal pass is refused
  while the sample Job Order is still running on a machine, and needs a reason when fewer
  were made than planned (OQC is not required for a sample).
- **Starter lists:** `db:seed` adds label-press breakdown reasons (UV lamp, anilox, web
  break, die station, tension, pneumatic) and starter stop / hold / machine change /
  additional issue / reject / scrap reasons and a label Defect Master (foil, varnish,
  die strike, winding …) **only where the list is still empty**; a factory list is never
  changed.
- **Machine capacity** (Machine Master: largest web width, colour stations, repeat range;
  blank = not checked) and **maintenance overdue** are Check In / scan warnings, never
  blockers.
- **Customer quality requirements** (Customer Master: over / under delivery %, AQL text,
  CoA, labels per roll, core, winding, splices per roll) are shown on the Job Order page and
  the traveller with the frozen label spec; never enforced.
- **Shipping labels:** qty per carton is suggested from the card (rolls per carton, × labels
  per roll unless the lot is in rolls); customer part no. falls back to the card's customer
  part code; a sample label shows the customer name and the request no. as reference.
- **Notifications:** each user may dismiss one (hidden until its situation changes) or
  snooze it 4 h / 24 h; critical ones can't be put away. A personal view setting, not audited.
- **Shift handover is a floor task:** the handheld (`/hh/handover`) writes (with area),
  receives and keeps the last received ones readable; operators may read (`shopfloor.handover.view`,
  migration grants it to the system role), the shift leader / supervisor writes and receives. The
  desktop page stays for the office (history, search, links).
- **Menu highlight:** only the item of the page on screen is lit (Link + `aria-current` from
  `locateNav`), never a parent path such as /bom or /reports as well.
- **Kept as they are (deliberately):** a started Job Order is not cancelled (complete it
  short with a note); QPA stays per label (the MRS rounds up per unit); the Master Card
  keeps one releaser (a second-person check needs the factory's approval rules first).

**External MES review (2026-12-17, user: "Sales, Purchase and WMS data = key-in fields only;
decide the rest").** What was built, and what was decided not to build:

- **Key-in references, no integration:** Sales order no. and customer PO no. on the PJO,
  supplier purchase order no. on IQC, WMS document no. on every material movement and the
  WMS receipt no. when an order is completed. Plain text, searchable, printed nowhere new;
  never checked against another system.
- **Yield & reconciliation** (`planning/reconciliation.ts`, Job Order tab): per step input
  (previous good + extra allowed), good, reject, yield %, and once the step is completed the
  quantity not accounted for; per material issued − returned − rejected − scrapped against
  the Master Card need for the finished good. Warning per process
  (`processes.unaccounted_warn_pct`, blank = none shipped) as a notification, never a block.
- **Process parameters:** an inspection template of type PARAMETERS named on the process
  (speed, tension, UV power, temperatures … with limits) is recorded on a running session
  like the set-up sheet (`setup_records.kind`); a value outside its limits is a notification,
  never a block.
- **QC hold reaches the rolls:** an OQC lot that fails puts every open roll of the Job Order's
  last step on hold (assumption: the lot is not tied to particular rolls, so all are held);
  only the QC decision (pass on reinspection, use as is) releases them, not the roll page.
  An IQC lot found bad after it was issued to an open Job Order is a notification.
- **Photo evidence:** camera / file photos on IQC / OQC inspections, in-process inspections
  (handheld) and NCRs (`quality_photos`, append-only).
- **Deviation / customer concession** (QC › NCR / CAPA › Deviations): asked by
  `qc.deviation.request`, decided once by somebody else with `qc.deviation.approve` (QC
  Supervisor); optional quantity, last day and keyed-in customer concession ref. An OQC
  use-as-is decision may name an approved one; it is never required.
- **Compare:** two Master Card revisions field by field (header, components, spec; list
  items matched by step / code) and sample rounds side by side.
- **Not built (decided):** RFID (scope is fixed and the factory has not asked); an effective
  date on a revision (release = in force now; a PJO keeps the revision it was made with);
  cost and pricing (not in scope); backup and disaster recovery (an operations task for the
  database server, not an application screen). The MES stays owner of its own master data
  (parts, Master Cards, processes, machines); Sales, Purchase and WMS only give numbers.

**User journeys brought up to date (2026-12-17).** Wording of every journey follows the
modules as they are now, and twelve were added (`web/src/modules/flows/more-flows.tsx`): sample
request, customer approval, first article & in-process check, machine stop, correct an output
entry, approve a reject, shift handover, rolls & traceability, preventive maintenance, print tools &
ink, NCR / CAPA and deviation. Each step is the real page, dialog or handheld form; where one
record carries the journey (sample request, NCR, deviation) the step shown follows the record.
The manual maintenance journey is now "Take a machine out of use".

## One Production Job Order, no split (PLANNED 2026-12-23, not built)

User request: a Production Job Order (PJO) will later be created from a sales order, is
delivered as one order and is no longer split into Job Orders. It is scheduled
automatically; the planner steps in only for a cut queue or an urgent order. The user asked
for this plan first. Until a phase below is built, the present flow (PJO split into Job
Orders, every schedule applied by a person) stays in force.

**Flow**
1. A confirmed sales order line with one delivery date gives one PJO. Three delivery dates
   give three PJOs.
2. The system checks that it is ready: released Master Card with an active routine;
   quantity, unit and required date given; for every step an active machine that can do
   the process, with a speed that can be used for the order's unit.
3. Ready: the PJO is released (this freezes the Master Card revision, as now), its MRS is
   made from the calculated need, and it is scheduled.
4. Not ready: it is on a "Needs action" list with the cause and the next action. Today a PJO
   can't be created at all for a product without a released Master Card, so that case waits
   on the sales order line and the PJO is made once the card is released.
5. Shopfloor, QC, material and delivery all use the PJO number and its one barcode.

**What the planner enters:** nothing for a normal order.

| Information | Comes from |
|---|---|
| Part Code, quantity, unit, required date, customer, sales order and PO no. | Sales order (keyed in on the PJO until Sales exists) |
| Route, materials, die, colours | Released Master Card |
| Machine, planned start and end | Auto schedule |
| Material quantity | `cardRequirement()`, through the MRS |
| Urgent / cut queue, with the reason | Planner, only when needed |
| Hold, "don't start before", partial transfer, split over machines, extra quantity | Planner or supervisor, only when needed |

Kept up to date as master data, because the plan is only as good as these: machine speed and
setup time, Shift Calendar, QC and packing hours.

**Scheduling rules**
- A new, changed or cancelled PJO causes a new calculation.
- The result is applied by itself only when it makes no other order late (or later than it
  already was). Otherwise it stays a draft, with the impact, for the planner to decide, and
  is shown in the notification pane. `compareJobs()` works out this impact for a cut queue today.
- Running steps never move. Steps about to start need a frozen window: the default is 0 hours
  today, so an automatic plan could move work that is already prepared. Hours to be set by the factory.
- A cut queue is always a person's decision, with a reason, as now.
- Auto schedule doesn't look at material today. A "don't start before" date is therefore
  added; the present planned date of a Job Order is not used by the scheduler.
- Orders for the same label each count their own setup. Grouping them is a later improvement.

**Changes and exceptions**
- Sales order changed before production starts: the PJO follows and is scheduled again. This
  is a new rule, as only a draft PJO can be edited today; the MRS must follow too, and
  material already issued needs the planner.
- Changed after the start: the planner approves or refuses it. A started order is completed
  short with a note, never cancelled (present rule).
- Output short: extra quantity on the same PJO, but only for steps not yet completed (present
  rule). When a step is already completed, or the PJO is closed, a new PJO makes the balance.
- Large orders: no split of the order; split over machines and partial transfer per step stay.

**How it is built:** the `work_orders` table stays, because sessions, output, MRS, QC, rolls,
schedule and samples refer to it. Each PJO gets exactly one row, made by the system for the
full quantity and carrying the PJO number; users see only the PJO. Orders already split
finish the old way with their own numbers and labels. No production history is rewritten.

**Phases**
1. *One PJO to the floor:* the one internal row, one page, one number on the handheld, traveller, labels, MRS, QC
   and reports; release, hold, cancel and completion in one place; samples the same way.
2. *Automatic planning:* readiness check, Needs action list, release, MRS, schedule with the
   apply rule above, "don't start before".
3. *From the sales order:* only when a Sales module is built. Sales is outside the present
   scope ("Coming soon"); PJOs are keyed in until then.

**Assumptions (change if wrong)**
- One PJO = one Part Code, one quantity, one delivery date.
- The PJO priority starts as Normal; Sales does not set Urgent.
- The MRS is made automatically, but the store still issues the material.
- Completion stays a person's confirmation, never automatic.
- Automatic actions are audited as done by the system, with the event that caused them.

**To be confirmed by the user**
- Before phase 2: how many hours before its start is a step frozen?
- Before phase 3: is the PJO quantity the sales order quantity, or less the finished stock
  (which only the WMS knows)?
- Before phase 3: what % over or under the ordered quantity does a customer accept, and is it
  one figure or per customer?
- Before phase 3: who approves a sales order change after production has started?

## Handheld redesign delivered (2026-12-24, user request "match the web, improve what you can")

- **Logic:** a retry with changed figures is refused instead of answered with the first result
  (`SAVED_EARLIER`); IQC / OQC, roll, handover and machine-change writes are retry-safe; a session that runs
  out keeps the form; a lost refresh no longer closes a form; requests give up after 20 s; "today" on
  a machine is the working day of the Shift Calendar. `server/tests/shopfloor.test.ts`.
- **Look:** MES colour, logo, fonts, cards and badges of the web, light and dark; one set of parts (`ui.tsx`).
- **Workflow:** one scan field on the start screen for every barcode and a few buttons, the lists one step in;
  Output and Check Out always at the bottom, the rest under More; review before Check Out; Back goes
  back one step and asks before entries are lost; notifications open the handheld screen; an IQC lot left
  halfway is found again under Waiting lots.
- **Device:** installable (`handheld.webmanifest`; needs HTTPS or localhost), warning while the server can't be reached,
  sound and vibration (can be turned off), two columns on a tablet.
- **Not built, waits for the user's decision:** badge / PIN sign-in; saving on the device while offline.

## Business rules that need confirmation

The brief says not to invent these. Until answered, later phases are designed
to be configurable and the assumption is recorded here.

**Product ↔ Parent Code** – **answered 2026-11-20**: one Parent Code belongs to
exactly one product. The same artwork is never shared by two products; a
different product (e.g. another roll format) gets its own Parent Code. So the
product specification can live with the product / Master Card without a
separate many-to-many link. Product Master / Master Card is built (see below).

**A. Production Job Order vs Job Order** – **answered 2026-11-20**: the Job
Order is the Work Order, a child of the Production Job Order.
*To change (user request 2026-12-23, not built):* one PJO without a split, see
"One Production Job Order, no split".

**B. WIP identification** – the handheld brief makes the Job Order the
production reference and WIP barcodes optional. Still open: whether any
process needs roll / batch identification (then it becomes an optional scan).

**C. IQC / OQC on handheld or desktop** (shapes Phase 5 screens)
Which inspections happen at the machine or receiving bay with a handheld,
and which at a desk? Do "Check In / Check Out" mean physical movement into and
out of a QC area, or the start and end of an inspection?
*Built on these assumptions (2026-11-23, change if TBS differs):* Check In =
the lot goes on QC hold (IQC: a received part lot; OQC: finished output of a
Job Order); Check Out = results recorded, the lot is released (PASS) or held
for a QC supervisor's disposition (FAIL). Screens are responsive desktop
pages that also work on a phone / tablet; no separate handheld flow yet.
Result = FAIL when any check fails, any reject quantity is recorded, or a
CRITICAL defect is found. IQC dispositions: use as is / reject / return to
supplier; OQC: use as is / reject / rework (then one reinspection). Material
issue does not yet check the lot's IQC status (follow-up). Shipping labels
print through the browser (PDF / any printer) until the printer language is
known.

**D. Units and quantity rules** (blocks Phase 3 and 4)
Units actually used per process (pieces, rolls, metres, running metres,
sheets, kg)? Conversion rules (e.g. labels per metre from the artwork
repeat)? *Design:* unit of measure per transaction line, no single global unit.

**Also needed before Phase 3 / 4**
- **Material master source.** Component Codes (and later MRS) need material codes and
  descriptions, but general inventory is out of scope. Phase 2 added a minimal
  local list (BOM › Materials). Keep maintaining it here, import it once from
  TBS (CSV), or sync it from TBS regularly (database view / API)?
- **Customer / product reference** on the PJO: typed in, or taken from an
  existing source?
- **MRS issue limits:** may issued quantity exceed requested quantity? By how
  much, and who may approve it?
- **Shifts:** shift names and times, if output is reported per shift.
- **Handheld hardware:** scanner model / OS (Android keyboard-wedge scanners
  such as Zebra or Honeywell, or phones with camera scanning), and whether the
  floor Wi-Fi is reliable enough to skip offline mode.
- **Label printers:** printer model and language (ZPL, TSPL, or normal PDF
  printing), label sizes.
- **TBS reference material:** any screenshots, user manual or report samples of
  the current TBS Manufacturing screens, so names and field order can match.

## EPC (2026-12-24, user request)

Core › EPC gives every unit the WMS received its own label ID with a running
number per product, printed as a QR code or barcode and scanned at material issue.

Assumptions, to be confirmed by the user:
- The number is `<Material Code>-<running number>` (e.g. PPWG80-330-000001), not a
  GS1 / SGTIN code: that needs the factory's GS1 company prefix. No RFID encoding.
- The WMS is not connected: the store keys in its receipt (product, quantity per
  unit, number of units, lot, receipt no.).
- Scanning is offered, not required: material without an EPC label can still be issued.
- One unit can be issued in parts; what is left stays on its EPC.

## Assumptions made in Phase 1

- Single company, single site, no multi-tenancy.
- Users sign in with a username (often the employee number); e-mail optional.
  No e-mail delivery: forgotten passwords are reset by an administrator.
- Timestamps stored in UTC; shown in the browser's locale (en-MY format).
- Local development uses a native MySQL 8.4 Windows service
  (`LabelMES-MySQL`); `docker-compose.yml` is kept as an alternative.
