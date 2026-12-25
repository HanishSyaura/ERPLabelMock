# CLAUDE.md – Label MES

Label printing Manufacturing ERP. Scope is fixed: **BOM, Planning, Shopfloor,
QC**, **Sample** (user request 2026-12-15) plus minimum
supporting functions. Don't add other ERP modules. TBS ERP was the starting
point only (user decision 2026-12-16): this is an enhanced version, not bound to TBS
names, menus or screens. Plan, open questions, assumptions: `docs/DEVELOPMENT_PLAN.md`.
Database conventions: `docs/DATABASE_DESIGN.md`.

## Commands

```bash
npm run dev:server   # API http://127.0.0.1:3000/api/v1 (server/.env)
npm run dev          # UI  http://127.0.0.1:5173 (proxies /api)
npm run typecheck    # server + web, strict
npm test             # server Vitest suites (TEST_DATABASE_URL, *_test DB, truncated per test)
npm run build
npm --workspace server run db:migrate:dev   # create/apply migrations (commit them)
npm --workspace server run db:seed          # reference data (idempotent, any environment)
npm --workspace server run db:seed:dev      # DEV ONLY role test accounts
npm --workspace server run db:seed:demo     # DEV ONLY demo data for every module (through the API; safe to rerun)
npm --workspace server run db:seed:cut-queue # DEV ONLY today's cut queue story on the Machine Schedule (once per day)
npm --workspace server run db:seed:breakdown # DEV ONLY machine breaks down mid-job, nothing decided yet (rerun = start again)
npm --workspace server run bootstrap:admin -- --username … --name "…"
```

Run typecheck, test and build before declaring work done.

## Rules

- **Menu:** `web/src/config/navigation.ts` is the single menu source (routes,
  sidebar, breadcrumbs). Names and order are ours to improve (no longer TBS names,
  2026-12-16); keep old paths working with a redirect when a route moves.
  A page not built yet renders `NotBuiltPage`; set `built: true` and register
  the component in `PAGE_REGISTRY` (`web/src/app/router.tsx`) when done.
  Detail/create routes go in `MODULE_ROUTES`. All master data lists sit in
  the **Master Data** module (`/master-data/*`, user request 2026-11-23):
  Product Master, Product Group Master, Product Category Master, (Die Cut Master: not in the menu since 2026-12-23, user request; page, data and die picker stay, opened from the Master data setup journey),
  Process, Machine Category, Machine, Routine Master, Reason Code, Defect
  Master, Inspection Template, Colour Standard Master, Unit of Measure, Customer Master, End User
  Master, Supplier Master,
  Warehouse Master (2026-12-15, `masterdata/references.routes.ts`,
  mounted at `/master-data`). Units are validated against the master with
  `checkUoms()` (defaults seeded by `db:seed`); customer / supplier fields
  keep their text and suggest from the masters (`reference-pickers.tsx`); a
  Master Card customer code found in the Customer Master gives the product
  the customer's name on release. **Master links (2026-12-16):** die, print tool, ink batch
  and roll locations are `WAREHOUSE/LOCATION` from the Warehouse Master (`LocationSelect`,
  `checkLocationRef()`; a value typed before is kept until changed); every unit field is
  `UomSelect` + `checkUoms()`; customer / supplier / end user text suggests from its master
  and `NotInMaster` / `useMasterHint` warn when it is not there (still accepted); dies are
  picked with `DieCutField` (search), never a capped list. Part Master is the `materials` table (Component Codes / MRS use it);
  a part's category kind decides its spec fields (`PART_KIND_FIELDS`,
  web/src/modules/master-data/api.ts). Die rules (repeat from 1/8" CP gear
  teeth, labels around fit the repeat) live in `die-cuts.routes.ts`. Old paths redirect in the router.
  The routine is set only on the Master Card (no Production Routine Master).
  Orders are completed from the PJO detail page; the four material registers
  are tabs of one Material Movement register; the BOM page is one Parent Code
  list with its product.
- **Product Master replaces Part Master (2026-12-23, user request):** `/master-data/product-master`, table `materials`,
  tabs Raw Material (everything but finished goods) and Finished Goods. It holds **Material Codes**, the codes the WMS tracks
  (text only, no integration): a raw material's is `code`; a finished good's is `material_code` (optional, unique over both
  columns, `checkMaterialCode()`), next to its Part Code (`code`). A **Part Code** is something else: one unique code per label with artwork,
  customer, label description, raw material, colour and measurement (the `boms` row). Never call the item list Part Master
  on screen; "Part Master" in these notes = Product Master. **NMI No is removed from the whole system** (user request); only the
  unused `nmi_no` column stays because other worktrees share the database.
- **Part Master / Master Card (2026-11-24):** Part Master (`materials`) is the
  only item list – raw materials, packaging and finished goods (`partType`).
  A finished-good part's Artwork No. = its Parent Code (`materials.bom_id`,
  unique); giving it one creates the hidden `products` row that owns the
  Master Card revisions (code / name / unit / status follow the part via
  `syncProductFromPart`). The Master Card is its own BOM sub-module (BOM › Master Card,
  `/bom/master-card/:productId`); the BOM sub-module is named Bill of Material.
  A finished label is created only by New Master Card (`/bom/new-product`), which adds its part (2026-12-22, user
  request): never send a user to Part Master to make a card. It starts from an existing Part Code without a card
  (chosen, or `?parent=`); no Part Code, no Master Card (2026-12-23, user request). The Part Code window
  (`PartCodeDialog`) also updates the artwork of an existing Part Code, chosen first with
  separate filters; only the file and a change note are entered there.
  The draft form has the entries of New Master Card in the same places, `HeaderEntries` … in `card-fields.tsx`, 2026-12-23: Mate, Detail and Special Instruction are not entered, only shown there while an older card has one; everything the Part Code has (customer, description, materials, colours, measurement) is locked there and follows it; only what it lacks is entered; End User is optional; Form is a choice, `options` in `SPEC_GROUPS`.
  The draft form keeps the header on top with tabs under it (AFRF-CS, Material Spec - Engineering,
  Process Detail - Engineering, Review & release – `SECTIONS`), entries in the same places as the customer's
  screens (2026-12-23, user request; `card-fields.tsx`, shared with New Master Card).
  **Card format (2026-12-22, user request): only the entries of the customer's card** –
  `SPEC_GROUPS` (web), `FORMAT_KEYS` (`product.service.ts`), `card-process.tsx`: header (part
  code, art no., measurement H x W, customer / part code, end user, prepared / approved by), Product
  Specification, BOM detail (material search that adds a Component Code, Manual QPA tick; sizes shown from Part Master), Die Cut Spec, Process Detail (no Printing Machine block since 2026-12-23: it repeated the printing step). Don't add
  others. Label shape / gaps / core / print method / colours, waste allowance, `usedFromSeq` and
  per-part sizes are no longer entered: released cards keep them, the API still reads them, a new
  draft starts without them (`formatSpec()`). Labels per roll and rolls per carton come from Part Master
  (`pcsPerRoll`, `packQty`, `withPacking()`) and freeze on release / sample. One menu item per
  page: the four material registers are tabs of Planning › Material Movement
  (`?type=`); orders are completed from the PJO page (no utility menu).
  Card sections live in the revisioned `spec` JSON (header, AFRF-CS, die cut
  spec, `bomDetail`, `processDetail`). QPA is computed only
  in `server/src/modules/bom/qpa.ts` and returned with its formula text – never
  re-implement it in the web. **No stock in this system (2026-12-16, user request):**
  quantities per location, reorder and DO hold belong to the WMS (`part_locations` and the
  reorder columns stay in the database, unused; no route, screen or IQC store step). The
  Warehouse Master is only a list of places (die, print tool, ink, roll locations).
  `requireIqc` blocks issuing lots without a passed IQC.
- **Art No = Part Code (2026-12-22, user request):** one code for a label, `<customer code>-<running
  number>` counted per customer (`A012-00172`), made only by `nextArtNo()` (`bom/art-no.ts`); a new
  Parent Code needs `customerCode` (active, Customer Master) and its finished-good part takes the
  code (never typed). Component Codes are `<Art No>-NN`. Codes can be renumbered
  (`db:renumber-art-no`, dry run unless `--apply`) while released cards stay frozen, so card rows are
  matched by line number (`withCurrentSonCodes()`), never by the full Component Code.
  `server/tests/art-no.test.ts`.
  **Artwork details (2026-12-23, user request):** materials (up to 10 codes or specifications in words, suggested from Part Master),
  number of colours (form default 4) and measurement H x W belong to the artwork revision (`ArtworkDetails`,
  `bom.service.ts`; optional, a change = a new revision); a label's first draft card starts with them (Mate, Color "4C",
  Measurement), later changes never touch a card. New Master Card never asks again for what the Part Code has: `findMaterials()` also
  makes its Part Master materials the first Component Code rows; a specification in words is named there, to be chosen. Form: `artwork-details.tsx`, shared with New Master Card.
  The window that makes one is called **New Part Code** (user request 2026-12-23) and says to key it in before the quotation;
  the quotation form (Sales, demo) opens the same window from an item without a Part Code and takes the new code (user request 2026-12-24; Sales / Customer Service has `bom.create` for it); nothing checks the order. Transfer to Master Card opens the draft form. A released Master Card has New sales order (`sales.order.manage`), which opens the form with its customer and Part Code. A new card starts with Sample Count 0. The form shows the next Part Code (`peekArtNo()`); the number is taken on save.
- **Unit conversion (2026-12-14):** labels ↔ web metres ↔ m² ↔ finished rolls ↔ kg
  only in `server/src/modules/bom/conversion.ts` (`convertQuantity`), returned
  with the formula; a unit with missing data is null and says what it needs –
  never guess or re-implement it in the web (`ConversionPanel` shows it).
  `GET …/conversion?qty=&unit=&sonCode=` on a Master Card revision and on a Job
  Order (uses the card frozen on its order). Results are not rounded; the
  caller rounds. Metres = full web before slitting. `server/tests/conversion.test.ts`.
- **Waste allowance and MRS need (2026-12-14):** material need = net (QPA × labels) +
  setup + running, only in `server/src/modules/bom/requirement.ts`
  (`cardRequirement()`), returned with the formula – never in the web. Allowance per
  process in `processDetail` (`setupWasteM`, `runningWastePct`); `bomDetail.usedFromSeq`
  = process a part is first used in (its waste counts from there; unset: web parts from
  the first process, others none). No allowance = QPA × quantity, as before. The MRS
  template suggests need less already requested, from the card frozen on the order; the
  calculation is kept on `mrs_lines.calc_*`. Missing data gives no total, never a guess.
  `server/tests/waste-allowance.test.ts`.
- **Colour standards (2026-12-14):** ΔE2000 only in
  `server/src/modules/masterdata/colour.ts` (`compareColour()`, checked against the
  published test pairs) – never in the web. The L*a*b* target, its measurement
  conditions, substrate and tolerance are a `colour_standard_revisions` row
  (append-only, triggers); a change = new revision with a reason; refer to a revision
  id, never only to the standard. No tolerance = ΔE without pass / fail; none is
  shipped. Swatches (`screenPreview()`) are approximate, never a reference.
  `server/tests/colour-standards.test.ts`.
- **QC (Phase 5, `server/src/modules/qc`):** rules live in
  `inspection.service.ts` (Check In = QC hold, Check Out = results; FAIL when a
  check fails, any reject, or a CRITICAL defect; dispositions by
  `qc.*.disposition` only; one reinspection after REWORK; OQC total ≤ last
  process good output). Inspections copy template checks at Check In; labels
  freeze printed values; reprints need `qc.label.reprint` + reason.
- **Printed documents (2026-11-24, `server/src/modules/documents`, `web/src/modules/documents`):**
  every printable record (PJO, Job Order traveller, MRS, Master Card, IQC / OQC
  report) prints through `PrintDocumentButton` with a **document template**
  (System › Document Templates, `system.documents.manage`): page, header with
  the shared company letterhead (`document_settings`, logo as a small data URL),
  content sections (order, titles, table columns), notes, signatures, footer
  with `{docNo} {printedBy} {printedAt} {page} {pages} {company}`. One active
  default per document; nothing printed is stored. Sections / columns per
  document are declared in `web/src/modules/documents/config.ts` and filled by
  `data.ts` from the normal detail endpoints. `render.tsx` measures and paginates
  (tables split by row with repeated headings); print and PDF (html-to-image +
  jsPDF, loaded on demand) use the same pages. Paper colours are the fixed
  `.doc-paper` tokens (always light). The **Master Card** prints only the customer's sheet (2026-12-22, user
  request: Art No … Packing, revision strip, prepared / approved by); its built-in layout has no
  letterhead or footer (`bare`), artwork is an optional section, and Machine / Setup / Speed list the
  machines of the step's category (`stepMachines()`), never a chosen machine. Shipping labels keep their own label templates.
  **Letterhead picture (2026-12-23, user request):** `document_settings.letterhead`, one PNG / JPEG of the whole letterhead (Document Templates ›
  Company letterhead). When set it prints across the top of every document, the Master Card included, in place of logo and company text;
  `header.showLetterhead` turns it off per template (missing on an older template = on).
- **Order numbers (2026-12-24, user request):** sales order `SO<YY><8 digits>` (`SO2600016182`), Production Job Order
  `P<YY>-<last 5 digits of the sales order>-<NN>` (`P26-16182-02`, NN = running number within that sales order, never reused), made only by
  `nextSoNo()` / `nextPjoNo()` (`planning/order-no.ts`). Without a sales order no. (sample, order by hand) it stays `PJO-<year>-<number>`.
- **Production Order sheet (2026-12-24, user request):** the PJO prints as the customer's own form (`DocTypeDef.sheet`, serif, letterhead
  picture, no footer): `productionOrder()` in `documents/data.ts`, content only from `productionSheet()` (`planning/production-sheet.ts`,
  `GET …/production-job-orders/:id/sheet`). **One barcode = the job no.**, never one per process; a draft prints the same from its Master Card.
  Steps are numbered in tens; machine = assigned, else planned, else the card's default machines; pick list = calculated need rounded up
  (packs to one decimal); an entry without data stays blank. `orderType` / `soItemRemark` (PJO) and Customer Master `area` are only printed.
  `server/tests/production-order-sheet.test.ts`.
- **Labels (2026-12-09, user request):** shipping, machine and Job Order labels all
  print through a label template of their type (System › Label Templates): fields,
  order, caption, size, barcode, company / logo, title, bottom line; one default per
  type. Fields per type: `server/src/modules/qc/label-fields.ts` and
  `web/src/modules/labels/config.ts` (keep them the same). `LabelPaper` is the only
  drawing of a label (black on white, text as large as fits), `printLabels()` the only
  way to print one. Machine / Job Order barcodes always hold the scanned code.
  Shipping labels freeze values and look when made.
- **One dashboard per module (2026-12-24, user request):** only MES calls it **Production Whiteboard** (`/`); Core (`/master-data`), Sales (`/sales`),
  WMS (`/wms`) and Configuration (`/system`) have a page **Dashboard**, first in their menu; Purchase gets one with its pages. All are listed in
  `DASHBOARDS` (`web/src/modules/dashboards/sources.tsx`: API path, permission, sections); `AreaDashboard` draws the pages, `components/dashboard.tsx`
  holds what they share (Board, Arrange, `FigureCards`). **Home (`/modules`)** has "My dashboard" (`home-dashboard.tsx`): each user picks and orders
  sections from every dashboard they may view (kept per user in the browser; `onHome` = there until they choose). New section = add it to its
  dashboard only. Figures come from the server (`documents/area-dashboards.routes.ts`), prices never. `server/tests/area-dashboards.test.ts`.
- **Production Whiteboard (2026-12-17, user request):** the dashboard renamed (page `/`, open to every
  signed-in user, never a permission on the page). Sections in `SECTIONS` (`web/src/pages/dashboard.tsx`):
  a section shows only when the server sent its data (the server decides by permission); each user
  orders / hides them (Arrange, kept per user in the browser); half-width runs pack into two columns.
- **Dashboard (2026-11-24):** an operational page, not module navigation (no
  module shortcuts; the sidebar is the only menu). `GET /dashboard?period=today|7d|30d&processId=`
  (`server/src/modules/documents/dashboard.routes.ts`) counts everything live per
  module the user may view: KPIs, Job Order progress (finished = good of the LAST
  route step, grouped by unit), schedule by the PJO required date (plant day via
  `lib/day.ts` – DATE columns are UTC midnight), machines with current session,
  WIP from `processQuantities` (waiting only when Check In would allow the step:
  previous step completed or partial transfer approved), material, quality by
  period, one alert list (severity, role, next action, link) and activity from
  transaction tables. KPIs open lists filtered the same way: Job Order list
  `status=A,B`, `due=overdue|today|week`, `completedFrom=YYYY-MM-DD`; MRS
  `status=OPEN,PARTIALLY_ISSUED` (statuses validated – unknown = 422). Add figures
  on the server, never in the page; covered by `server/tests/dashboard.test.ts`.
- **Cancellation and closure (audit 2026-11-24):** cancelling a Job Order (or an
  order, which cancels and audits each Job Order) cancels its MRS that never
  moved material; an MRS with material out stays open for returns (dashboard
  alert until returned). Order completion is blocked while an OQC lot of its
  Job Orders is in inspection or on hold; rework not reinspected is a warning.
  `server/tests/workflow-gaps.test.ts`.
- **Choosing from a master (2026-12-23, user request):** one search box, `SearchSelect` (`components/search-select.tsx`;
  `freeText` keeps typed words). Customer, end user, supplier and artwork material use it; a plain `Select` is for short fixed lists.
- **Customer approval is hidden (2026-12-23, user request; not removed):** `SHOW_CUSTOMER_APPROVAL` (`web/src/config/features.ts`) takes its page,
  Master Card block, journey, notification and permission off the screen; API, rules and data stay. **Sample management is hidden the same way** (`SHOW_SAMPLE`); only the Sample badge on an order that is one stays.
- **One page per label (2026-12-23, user request):** Part Code and Master Card keep separate data and revisions but share one page,
  `/bom/master-card/:productId`, where Artwork and Component Codes are tabs (`PartCodeTab`, `bom-detail-page.tsx`). `/bom/:id` goes there; it stays
  a page of its own only for a Part Code without a Master Card.
- **Master Card page (2026-12-23, user request):** summary card on top (artwork, Part Code, status, customer, end user, measurement, who signed),
  then the tabs; blocks are label / value rows (`FactRows`), an empty entry reads "Not entered". Mate is called **Material**; Detail and Special
  Instruction show only when a card has them; Part Code and Art No are shown once.
- **List filters (2026-12-23, user request):** one separate labelled `Filter` (`components/table-tools.tsx`) per column of a list, all filtered by
  the server. The Master Card list (`LABEL_FILTERS`) has them in the order of its columns: artwork with revision, Part Code, Label Description, Customer,
  End User, UOM, Material Used, Status, Updated. The Production Job Order list too (`PJO_FILTERS`, 2026-12-24; they count in the numbers on its tabs).
- **Paging:** the user chooses the rows per page under any table (default
  10, one choice for every table, kept in the browser; `PAGE_SIZES` in
  `web/src/lib/api.ts`). `api.list` sends it with every `page=`, so never pass a
  `pageSize` for a table, and always pass one for a list to pick from. Every `DataTable` is paged: pass `page` / `pageCount` /
  `total` / `onPage` for server paging (lists that keep growing), otherwise it
  pages the rows itself. Hand-written tables use `<Paged>`. Tables with form
  inputs or a line to pick stay on one page.
- **daisyUI style (2026-12-16, user request, whole app; replaces neobrutalism):**
  daisyUI 5 plugin with two themes, `light` and `dark` (`data-theme` on <html>, else the
  system setting), in `web/src/index.css`. Use daisyUI components and theme colours
  (`btn`, `input`, `select`, `badge`, `card`, `menu`, `tabs`, `table`, `modal`,
  `alert`, `bg-base-100`, `text-primary` …). The app tokens (`bg-surface`, `text-muted`,
  `border-line`, `edge`, `lift`, `bg-action`, `*-fill`, `text-on-fill`) are derived from the
  theme and still valid. Sentence case, plain words. Quantities on screen go through
  `formatQty()` (not in inputs or printed labels). The Master Card page is
  read-only; `?mc=edit&step=` opens the draft form (moving on saves, leaving
  unsaved asks).
- **Look (2026-12-23, user request; taken from the look of the Evolve "Zora" MES, no code or
  features copied):** Inter + Geist (`font-display`, headings), neutral greys, floating gradient sidebar,
  rounded page panel, pill tabs / search, dotted status badges, grid-lined tables. Each area has one
  colour: `AppShell` sets `html[data-module]`, `index.css` gives `--brand*` for the sidebar, main
  buttons, active choices (`bg-action`) and focus only. A status never uses it: `primary`, `success`,
  `warning`, `info`, `error` mean the same on every page. The handheld is in the MES colour too (2026-12-24); sign-in is in the MES colour (`AuthLayout`).
  Printed labels keep DM Sans. Name and logo on screen: Zora Pro ERP (user request 2026-12-23), only through `components/logo.tsx`; the logo in the header opens the Modules page, and so does signing in (unless a page was asked for); printed
  documents use the company letterhead.
- **Modules page (2026-12-23, user request):** `/modules` (grid button in the header) offers the areas in `AREAS`
  (`config/navigation.ts`): Core (all master data), MES (everything of production, one colour), Configuration
  (System), and Purchase, Sales, WMS shown as "Coming soon" only – don't build them. The sidebar lists the menu
  of the area on screen. `/` stays the Production Whiteboard, in the MES colour like every page with the MES menu. New menu module = add its id to an area.
- **EPC (2026-12-24, user request):** Core › EPC (`/master-data/epc`, `planning/epc.service.ts`, table `epc_tags`): one label ID per unit the WMS received
  (roll, tin, box), `<Material Code>-<6 digit running number per product>`, made by keying in the receipt (the demo WMS does not make them). Scanned at issue, additional
  issue, return, reject and scrap through `epcForMovement()` inside `recordMovement()`: it gives the line, quantity and lot (IQC rules stay; an MRS the demo WMS handles moves that lot in `moveStock()`), an issue takes from the
  unit, a return gives it back, one with nothing left is refused. Optional: a movement without an EPC still works; an EPC scanned into the lot field counts.
  It follows single units only: never add units up to a stock figure. Label type EPC in Label Templates. `server/tests/epc.test.ts`.
- **Core Dashboard (2026-12-23, user request; Core home until 2026-12-24):** `/master-data` (sections in `pages/core-home.tsx`, first page of Core): records per master, needs
  action, latest changes, all from `GET /master-data/overview` (`masterdata/overview.routes.ts`), only for masters the user may
  view. Needs action lists only what an existing rule stops or limits (rule named in the code), never an empty optional entry. Latest
  changes come from the audit trail without old / new values. New master page = add it to `MASTERS` there too. `server/tests/core-overview.test.ts`.
- **Zora UI concepts (2026-12-23, user request):** header: `ModuleSwitcher` ("Go to"), date and time, notifications as a
  dropdown (All / Unread, Mark all read; a row stays unread until opened), `HelpButton` (the user journeys; they are not in the sidebar, user request). Sidebar
  (`components/sidebar.tsx`): search, order, list / compact / grid, collapse, all kept per browser; Core and Configuration
  group their pages in `sections` of `AREAS` (a new master page = add its id there);
  Sales and WMS list every page directly, one section per page, no sub-list (2026-12-24, user request). Every list with a toolbar (or
  `tools`) gets the grid tools in `DataTable`: `splitToolbar()` puts search left, choices with an "All" option
  (first option value "") behind Filter, what follows the `flex-1` spacer right; Columns, Download (CSV as on screen; a
  server-paged list gives its page), full screen, row numbers with ticks (`selectable={false}` when a table has its own),
  column menu (sort, group, pin, hide). Pass toolbar items in a fragment, not a wrapping div. Floating panels = `PopMenu`.
- **Machine Schedule timeline (2026-12-08; 24 hours and machines only 2026-12-24, user request):** `schedule-timeline.tsx`
  shows real sessions left of now, the applied plan right of it, one row per machine (grouped by process, never by Job
  Order) and one column per hour. A board day is always 24 hours from the earliest shift of the Shift Calendar
  (`boardDays()`; 08:00 without shifts), so a night shift stays with the day it starts on. Working hours are DAY
  08:00–20:00 and NIGHT 20:00–08:00, kept in the Shift Calendar, never in code. Hover = details; click a bar =
  `WipDialog` (progress per process and the cut queue); click a machine = `MachineJobsDialog`, every job assigned to it on
  any day (`GET /planning/schedule/machines/:id/jobs`, `machineJobs()`); never a page jump.
  `GET /planning/schedule` returns `sessions`, `windows` and `shifts` for it.
  The page has no table of the planned steps (2026-12-24, user request; the timeline shows them),
  only "Not planned"; the review of a draft plan keeps its table.
- **Cut queue by drag and drop (2026-12-24, user request):** on the timeline a planned bar can be dropped only at the front of
  a machine's queue, right after the job running now (`useQueueDrag`, `onCut`). It is Urgent insert with the Job Order already
  chosen: `UrgentDialog drop` asks the reason, `ReviewDialog drop` shows impact and decision; leaving discards the draft. Never the
  middle of the queue. On its own machine the scheduler still picks the machine. Dropped on **another machine** the dragged step goes there and
  stays (`move` of `POST /planning/schedule/urgent`): machines from `moveTargets()` (Master Card category, working, with a speed), user also needs
  `shopfloor.machine.change.approve`; kept in the draft's summary, and applying it makes a normal machine change. Touch and keyboard use Urgent insert.
  The list of a machine (`MachineJobsDialog`, any day) has the same with a handle per job: drag it to the top, or press it.
  Drag logic for both: `queue-drag.tsx`.
- **Production time (2026-12-08, user request):** no production in a break,
  during a breakdown or outside the shifts. `workedSpans()` (`calendar.rules.ts`)
  is the one rule for sessions: timeline, session list and utilisation use it
  through `workedTime()`. Overtime counts when somebody checked in or out in it.
  The board draws server spans only (`worked`, `expected.parts`): planned steps
  at the time expected now (`liveForecast()`), `waiting` steps without a bar.
- **Notifications (2026-12-08, user request):** what waits for somebody
  (machine down, cut queue, draft plan, overdue, hold, QC decision …) is shown in
  the notification pane (bell, `web/src/modules/notifications`), never as a
  banner on a page or the dashboard. `GET /dashboard/notifications` = dashboard
  alerts + `notifications.service.ts`; add new ones there. Messages about the
  record or form on screen stay on that page.
- **Delivery check (2026-12-08):** `delivery.service.ts`
  (`GET /planning/schedule/delivery`, nothing stored) replays the applied plan
  from now with real progress and lists why each open Job Order can be late
  (issue = cause + next action + link). Add causes there, never in the page.
  Scheduler rules behind it: `expectedOutput()` (a short step carries on to the
  next), later jobs fill idle machine time, one die never on two Job Orders at
  once (`Process.usesDie`), late = last step + `finishHours` (QC and packing,
  kept from the applied run).
- **Machine down on the schedule (2026-12-08):** `openDowntime()` is the one
  source (board `downtime`, delivery `down`, scheduler `availableFrom`).
  `machine_breakdowns.expected_ready_at` (`shopfloor.breakdown.release`) lets
  auto schedule plan on a broken machine from then and choose waiting or
  moving; none or passed = the machine is not used. A started step stays tied
  to its machine until Change Machine, so the delivery forecast (`stay`) waits.
- **Machine choice (2026-12-08, user request):** a Master Card step names a
  machine *category* only (blank = any machine that can do the process), never a
  machine. Auto schedule picks the machine in that category that finishes the
  step earliest (`machinesFor()` in `schedule.rules.ts`); a step already started
  or moved by a person keeps its machine. Auto schedule takes
  setup time and speed only from Master Data › Machine. The card also states a default machine, setup time,
  and speed (2026-12-22, user request): shown on the card, not used by auto schedule.
  The draft form also edits what New Master Card enters elsewhere (`part-details.tsx`, 2026-12-23): UOM, category, group, pcs per roll and rolls per
  pack are saved in Part Master, BOM qty on the Part Code (new Component Code revision, the draft takes it), all with Save draft.
  Default machines are several per process since 2026-12-23 (`defaultMachineIds`, checkboxes of the category's machine codes; one `defaultMachineId`
  on older cards, read with `defaultMachines()`). The Die Cut Code is typed (`spec.dieRef`, not checked; Feed Length and UPS are entered);
  older cards keep `dieCutId` until another code is typed. One die on two Job Orders is known by its code (`dieKey()`).
- **A Job Order step belongs to a machine (2026-12-09, user request):**
  `machine-lock.ts` is the one rule: started / moved → that machine; in the
  applied plan → the planned machine; else the Master Card's category. Any other
  machine needs a machine change: everybody on the floor may request
  (`shopfloor.machine.change`), an approver decides; an approver's own change
  applies at once. Split production lifts the lock. Scanning a job on another
  machine returns `eligibility.change`, so the handheld offers the request there
  (`/hh/changes` = requests and decisions).
- **Authorise a step (2026-12-08):** `AuthorizeDialog` (Job Order page and the
  `authorise` user journey) allows partial transfer, split and extra quantity.
  Auto schedule follows the first two (`readyAt` / `addSecondMachine` in
  `schedule.rules.ts`): at most one added machine, so a step can have more than
  one schedule operation (one per machine). Extra quantity is never planned.
- **Printing floor control (2026-12-14):**
  **Stops** (`downtime.service.ts`): reason code category DOWNTIME, one open per machine,
  session keeps running and the machine status stays RUNNING; Check Out / breakdown end it.
  **In-process inspection** (`qc/process-inspection.service.ts`): one step, append-only, on a
  running session. `firstArticleState()` is the one rule for `Process.requireFirstArticle`:
  no good output (waste yes, breakdown never refused) until the latest first article of the
  step on that machine passed. Colour readings go through `judgeReadings()` (current revision
  of the standard, `compareColour()`), also for ink batches.
  **NCR** (`qc/ncr.routes.ts`): closing needs root cause and every action done; never changes a lot.
  **Maintenance** (`maintenance.routes.ts`): one open order per plan; takes the machine out and
  back only through `setManualStatus()`; next date = finish day + interval.
  **Print tools** (`print-tools.routes.ts`): `toolState()` says whether a tool fits a Job Order's
  frozen artwork (shown, not blocking); a new artwork or colour clears the pre-press check.
  **Ink** (`planning/ink.routes.ts`): balance only by transactions; no issue when expired or off colour.
  **Reports** (`server/src/modules/reports`): columns + rows from the server, never add units or
  processes together; add a report to `REPORTS`. Traceability = `trace.service.ts`.
  Web: `FormDialog`, `LookupField`, `useUrlFilters` in `components/forms.tsx`.
  `server/tests/floor-control.test.ts`.
- **Shift handover (2026-12-16, user request):** `handover.routes.ts` `snapshot()` stores the floor
  (v2) with record ids: running jobs (first article), machines down, the shift summary (output
  per machine and unit, stops, breakdowns), floor items of the writer's notification pane, rolls
  on hold and the applied plan of the next shift. Which shift leaves / comes next only in
  `handover.rules.ts` (Shift Calendar, breaks included); a shift that has not started can't
  hand over. Shown by `HandoverFloorView` (desktop with links, handheld `/hh/handover` without);
  older handovers have running + down only. Handheld first (2026-12-17): area, received ones stay
  readable, operators read (`shopfloor.handover.view`). `server/tests/handover-rules.test.ts`.
- **Print production follow-up (2026-12-14):** Master Card colours = `spec.colourSpec`
  (standard revision frozen at release, `card-colours.tsx`). Customer approval per artwork /
  colour revision: `approval.service.ts` (`approvalStates()`), blocks release only with
  `products.require_approval`. Set-up sheet = inspection template type SETUP on the process,
  answered with `answerChecks()` (`qc/checks.ts`, shared with in-process inspection), never
  blocks. Shift handover, rolls (`rolls.routes.ts`: name good output only, never change
  quantities), tool life (warn only), maintenance by running hours (`running-hours.ts`),
  OEE report, ink formulas (quantities from `/ink/formulas/:id/quantities`).
  `server/tests/print-production.test.ts`.
- **Sample management (2026-12-15, user request):** `server/src/modules/sample` (`/samples`),
  menu Sample › Sample Request. Request (accepted / declined once by `sample.approve`) → rounds,
  one open at a time. A round freezes a complete draft (`freezeForSample()`, card status
  SAMPLE: never edited again, may be released as it is; a change = a new draft based on it) or
  uses a sample / released revision, and makes a released PJO of kind SAMPLE + Job Order
  (`createSamplePjo()`), which runs through the normal shop floor and QC – never a second
  production system. Samples made = good output of the last step. Internal pass → send →
  customer answer; approved = golden sample, closes the request and writes Customer Approval
  rows for the card's artwork and colours. `products.require_sample` blocks a release without
  a golden sample of that exact revision (`sampleProblems()`). Stage = `stageOf()`.
  **Customer files / who confirmed / variants (2026-12-16):** `sample_files` (request: customer
  artwork or sample; round: evidence) and `sample_variants` are append-only; `setupLabel()` makes
  Parent Code + part + first draft for a new label; an answer is by CUSTOMER (name) or
  SALES_ON_BEHALF (sales user; only customers with `customers.sales_may_approve_sample`); a round
  plans its colour variants (`planned_variants`, one Job Order, usually 3); a chosen variant becomes new
  colour standard revisions (`adoptVariant()`), and the COLOUR approval points to them.
  `server/tests/samples.test.ts`.
- **Reason codes (2026-12-16, `planning/reasons.ts`):** categories ADDITIONAL_ISSUE, REJECT,
  SCRAP, DOWNTIME, BREAKDOWN, MACHINE_CHANGE, HOLD, all kept in Master Data › Reason Code.
  Breakdowns store the code (`checkReasonCode()`; the six old fixed reasons are inserted by
  `db:seed` when missing, creator null); machine changes and holds take an optional
  `reasonCodeId` (`checkReasonId()`) next to the required words. Never hard-code a reason list.
- **End-user review fixes (2026-12-17, plan "End-user review fixes"):** lot at issue only via
  `checkIssueLot()` (held IQC lot never, unknown lot warns); Check In material warnings via
  `materialWarnings()` (the first Check In: see Material before Check In); measurement targets from the job's Master Card only via
  `withCardTargets()` (`qc/checks.ts`); IQC / OQC accept number frozen on the inspection; colour
  readings judged on the frozen revision (`judgeReadings(…, frozen)`); a lookup with unpicked
  text never saves (`FormDialog`).
  **Decided for the user (same day, DEVELOPMENT_PLAN "Decisions taken"):** hold = `planning.jo.hold`;
  sample request accept = `sample.accept` (role Sales / Customer Service); sample round makes its
  MRS (`sampleMrs()`); internal pass refused while running, reason when short; starter reasons /
  defects only into empty lists (`STARTER_REASONS`, `STARTER_DEFECTS`); machine capacity and overdue
  maintenance = Check In warnings (`machineFitWarnings()`); customer requirements + frozen label spec
  via `customerRequirements()` (`GET /planning/work-orders/:id/customer`, Job Order page, traveller);
  notifications put away per user (`notification_hides`, never critical).
- **External MES review (2026-12-17):** Sales / Purchase / WMS numbers are keyed-in text only
  (`salesOrderRef`, `customerPoRef`, `wmsReceiptRef` on the PJO, `purchaseOrderRef` on IQC,
  `wmsRef` on movements) – never an integration or a check. Yield and quantity not accounted for
  only in `planning/reconciliation.ts` (`jobReconciliation()`, warn % per process). Process
  parameters = template type PARAMETERS on the process, recorded like the set-up sheet
  (`setup_records.kind`), never blocks. OQC FAIL holds the job's open finished rolls and only the
  QC decision releases them (`qc/hold-propagation.ts`). Photos: `qc/photos.routes.ts` (own
  unattached image uploads, append-only). Deviations: `qc/deviation.routes.ts` (decided once by
  someone else; optional backing of OQC use as is). Card compare: `bom/card-compare.ts`.
  RFID, effective dates, cost and backup are not built (DEVELOPMENT_PLAN).
- **User journeys stay in the journey (2026-12-17, user request):** `InlineStep` / `EmbeddedStep`
  (`flows/shell.tsx`) run a step in its own memory router over `PAGE_ROUTES` (`app/router.tsx`):
  a record opened or created from a step opens inside the journey with Back / Back to the step;
  only `/flows…` and `/` leave it. Only data passes between journey and pages (the normal API).
  Pages never replace the whole URL query (`withParams()`, `components/forms.tsx`).
- **Don't invent business rules** listed under "needs confirmation" in the
  plan. Build configurable structures and record the assumption.
- **No fake functionality.** No hard-coded figures, no buttons that do nothing,
  no mock data in production paths. Dev seed creates accounts only.
- **Config:** read `process.env` only in `server/src/config/env.ts` (zod). New
  variables go there and in `server/.env.example` (placeholders only).
- **Routes:** feature routers in `FEATURE_ROUTES` (`server/src/app.ts`).
  Validate with `body/query/params(req, zodSchema)`; throw `errors.*`
  (`lib/errors.ts`), never build error responses in routes. Success = `ok()`.
  An update reads its input with `changes(req, schema.partial())`: only the fields sent, never a default
  (`.partial()` alone fills defaults in). New update route = a test in `server/tests/partial-updates.test.ts`.
- **Permissions:** every route uses `requirePermission(key)` with a key from
  `server/src/modules/access/catalog.ts`. Never check role names. New key →
  catalog + role templates; `db:seed` grants new keys to template roles once.
  Never let an actor grant permissions they lack (`missingForGrant`).
- **Audit:** `recordAudit(tx, req.ctx, …)` inside the same transaction as the
  change. `audit_log` is append-only (DB triggers). Never put passwords,
  tokens or secrets in audit rows or logs (`REDACT_PATHS`).
- **Transactions:** multi-step writes use `db.$transaction(async (tx) => …)`.
  Document numbers via `nextNumber(tx, key, now)`.
- **Data:** master data deactivated, never deleted once referenced; transaction
  rows append-only (corrections = reversing rows); quantities `DECIMAL` with a
  unit per row; historical PJOs keep their exact BOM revision.
- **Component Codes are not shown (2026-12-23, user request):** screens, documents and messages name a material by its **Material Code** only.
  The Component Code (`sonCode`) stays the identity of a BOM line behind them (same material twice, history, card rows); send `materialCode` next to it.
- **BOM (Phase 2, `server/src/modules/bom`):** Part Code → Component Codes. Screens, documents and messages say **Part Code**, never Parent Code (user request 2026-12-23: they are one code; "Parent Code" in these notes = the `boms` row). Send the code with `partCodeOf()` and search with `codeContains()` (`bom/art-no.ts`): labels from before 2026-12-22 can still hold another `father_code`; code and columns keep `father*` / `son*` names. All
  writes go through `bom.service.ts` (lock row → expected revision → new
  immutable revision → audit). Artwork and component revisions are
  independent; never edit an old revision, never reuse a Component Code. Pure
  rules (description normalisation, quantity, diffs) in `bom.rules.ts`.
  Production Job Orders must store the ids from `productionSnapshot()`, or,
  when the Parent Code belongs to a product, from its released Master Card
  (`cardSnapshot()` in `product.service.ts`; one Parent Code per product).
  Master Card writes go through `product.service.ts` (one draft; release
  validates the spec and supersedes the previous; released rows are frozen
  by triggers).
  Files: `lib/file-store.ts` (type from magic bytes, random keys, thumbnails
  via sharp); never serve an unattached upload to anyone but its uploader.
- **Shopfloor (`server/src/modules/shopfloor`):** Job Order (= Work Order) is
  the production reference; Check In = start work, Check Out = end work. All
  session writes go through `session.service.ts`: wrap handheld writes in
  `idempotent()` (client transaction id), use `SHOPFLOOR_TX` (READ COMMITTED),
  lock machine row then route-step row. Eligibility rules live in
  `workOrderEligibility()` (used by scans and Check In – keep them one).
  **Waste (2026-12-14, `waste.ts`):** the API takes `waste[]` lines (type, qty,
  unit, defect, remark), never a bare reject: reject = sum of the lines. Types:
  SETUP, RUNNING (defect required), SPLICE, ROLL_END = reject; MATRIX, TRIM =
  planned, never reject. Other units convert through the order's Master Card,
  pieces rounded up. `production_waste` is append-only; rejects older than it
  show "cause not recorded". Defects offered = `applies_production`.
  `server/tests/waste.test.ts`.
  **Output corrections (2026-12-14, `correction.ts`):** `shopfloor.output.correct`,
  reason required. Never edit an entry: `correctOutput()` writes a REVERSAL row
  (exact negative, waste too) and a CORRECTION row, both at the entry's own
  machine, operator and `recordedAt`; who / when / why is in
  `production_corrections`. An entry is corrected once (correct its replacement
  next). Refused below what the next process used or OQC was offered, above the
  authorised quantity, or on a closed Job Order. Sum the rows for quantities;
  use `STANDING` / `isStanding` (`state.ts`) to list or count entries. Check Out
  and breakdown send `recordedGood`, refused when corrected meanwhile.
  `server/tests/correction.test.ts`.
  **Reject limits (2026-12-14, `reject-limit.ts`):** per process
  (`rejectWarnPct`, `rejectApprovalPct`, both optional, none shipped). Output is
  never refused for its reject. Above the approval limit (HOLD) there is no new
  Check In on the step or the next one and no Job Order completion until
  `shopfloor.reject.approve` approves up to a higher % with a reason
  (`reject_approvals`, append-only; latest on `approvedRejectPct`). Reject % is
  computed only in `rejectStatus()`: base = larger of target and good + reject
  while open, good + reject once completed. `server/tests/reject-limit.test.ts`.
  Status families are separate (`state.ts`): machine, session, Job Order –
  never mix them; Job Orders are never completed automatically. Quantity rules
  only in `processQuantities()` / `checkAddition()`. Output rows are
  append-only; never move historical output between machines.
- **Planning ops & material (`server/src/modules/planning/{material,completion}.service.ts`):**
  No Pre-Plan (removed 2026-11-23), no Daily jobs (removed 2026-12-24, user request: it repeated the tabs of the
  order list). PJO list stages = its tabs: planned / in_progress / to_finish (job done, only Finish order left) /
  completed, and what runs now, output today per step and finished quantity, all only in `pjo-progress.ts`
  (`stage=started` = in progress + to finish; `floor=`, `completedOn=` filters). MRS lines come only from the PJO's frozen BOM
  revision. Every material movement goes through `recordMovement()` inside
  `idempotent()`; limits live there (issue ≤ requested; additional only
  after full issue + reason; return / reject / scrap ≤ out on line).
  `material_transactions` are append-only. Completing a PJO goes through
  `completePjo()` (blockers, override + reason for warnings, closes MRS).
- **Material before Check In (2026-12-24, user decision):** the first Check In of a Job Order is refused (`ISSUE_MATERIAL_FIRST`, `issueFirstBlocker()` in
  `session.service.ts`) until every material on its MRS has something issued; a part of the quantity is enough, the rest is a warning. Not for a sample, a started
  job or a split order without an MRS; it never takes the job off the machine's list or the schedule. The material is scanned on the handheld Job Order screen and in the
  production journey (`handheld/job-material.tsx`: EPC, lot or Material Code), saved by the normal issue route. Operators, supervisors and the store have `shopfloor.material.issue`;
  making or cancelling an MRS stays `planning.mrs.issue`.
- **Same rules for desktop and handheld:** one backend service per action;
  handheld screens are separate mobile-first UI over the same API.
- **Handheld look and logic (2026-12-24, user request: match the web):** `web/src/modules/handheld`. Every screen is built from `ui.tsx`
  (`Panel`, `RowButton`, `Tile`, `FormScreen`, `Actions` = the bar at the bottom …), never its own boxes; `shell.tsx` = header, sign-in, menu.
  Start screen: one scan field for every barcode (`GET /shopfloor/handheld/scan/:code`, whole codes only) and at most five buttons; every list (own work, what waits, the tasks of an area) is one step in on `/hh/module/:id`, never on the start screen
  (`/handheld/home`). Steps of a screen are in the address (`useSteps()`), so the phone's Back goes back one step; a form with entries asks first
  (`dirty`). Every write goes through `useTransaction()` (`clientTxnId`, server `idempotent()` / `idempotentIf()`): the same id with other figures is refused
  (`SAVED_EARLIER`), never answered with the old result. A session that runs out keeps the form behind the sign-in. Show an error screen only when there is no data (`!q.data`):
  a lost refresh must not close a form. Requests give up after 20 s here only. The forms in `forms.tsx` also run in the web user journeys (`InHandheld` = false: no fixed bars, no sound).
  New notification = say its handheld screen in `links.ts`. Not built (needs the user's decision): badge / PIN sign-in, saving on the device while offline.
- **Frontend:** call the API only through `api` (`web/src/lib/api.ts`, adds
  CSRF + device id). Auth state only in `useAuth()` (memory, not persisted).
  Permission checks in the UI are hints (`can(key)`); the server decides.
  Colours are tokens from `web/src/index.css` (no raw palette classes or hex).
  Use `PageHeader`, `DataTable`, `Dialog`, `Field` from `web/src/components`.
  Flex/grid children holding tables or long text need `min-w-0`.
- **Tests:** backend suites use `tests/db-helpers.ts` (`setupDb`, `createUser`,
  `login`, controllable clock). Add a test with every business rule.
