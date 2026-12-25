import { Router } from "express";
import type { Deps } from "../../deps";
import { ok } from "../../lib/http";
import { requireAnyPermission } from "../../middleware/auth";
import { requireUser } from "../../middleware/context";
import { toolState } from "./print-tools.routes";

/**
 * Core Dashboard (GET /master-data/overview): how many records each master holds,
 * what is missing and stops or limits another function, and the latest changes.
 * Everything is counted at request time and only for the masters the user may
 * view. An item under "attention" always follows a rule that exists elsewhere
 * (named next to it); an optional entry that is empty is never listed.
 */
type Permission = "bom.view" | "planning.master.view" | "shopfloor.routine.view" | "qc.defect.view" | "qc.iqc.view" | "planning.mrs.view" | "planning.epc.view" | "qc.colour.view";
/** The permission of each master's page and the audit entities it shows (keys = page ids in the web menu). */
const MASTERS: { page: string; permission: Permission; entities: string[] }[] = [
  { page: "product-master", permission: "bom.view", entities: ["material"] },
  { page: "part-group-master", permission: "bom.view", entities: ["part_group"] },
  { page: "part-category-master", permission: "bom.view", entities: ["part_category"] },
  { page: "unit-of-measure", permission: "bom.view", entities: ["uom"] },
  { page: "epc", permission: "planning.epc.view", entities: ["epc_tag"] },
  { page: "print-tool-master", permission: "planning.master.view", entities: ["print_tool"] },
  { page: "process", permission: "planning.master.view", entities: ["process"] },
  { page: "routine-master", permission: "shopfloor.routine.view", entities: ["routine"] },
  { page: "machine", permission: "planning.master.view", entities: ["machine"] },
  { page: "machine-category", permission: "planning.master.view", entities: ["machine_category"] },
  { page: "handheld-device", permission: "planning.master.view", entities: ["handheld_device"] },
  { page: "shift-calendar", permission: "planning.master.view", entities: ["shift", "plant_calendar_day"] },
  { page: "defect-master", permission: "qc.defect.view", entities: ["defect_code"] },
  { page: "inspection-template", permission: "qc.iqc.view", entities: ["inspection_template"] },
  { page: "reason-code", permission: "planning.mrs.view", entities: ["reason_code"] },
  { page: "colour-standard-master", permission: "qc.colour.view", entities: ["colour_standard"] },
  { page: "customer-master", permission: "bom.view", entities: ["customer"] },
  { page: "end-user-master", permission: "bom.view", entities: ["end_user"] },
  { page: "supplier-master", permission: "bom.view", entities: ["supplier"] },
  { page: "warehouse-master", permission: "bom.view", entities: ["warehouse", "storage_location"] },
];
/** Written on a master record by daily work: not a change of the master. */
const DAILY_WORK = ["DOWNTIME_STARTED", "DOWNTIME_ENDED", "PRINT_TOOL_USED"];
const REASON_CATEGORIES = ["ADDITIONAL_ISSUE", "REJECT", "SCRAP", "DOWNTIME", "BREAKDOWN", "MACHINE_CHANGE", "HOLD"] as const;
const RECORDS_SHOWN = 5;
const CHANGES_SHOWN = 12;

interface Attention {
  key: string;
  page: string;
  title: string;
  /** What it stops or limits. */
  reason: string;
  /** What to do about it. */
  action: string;
  count: number;
  /** The first records, with their id when they have a page of their own. */
  records: { id: string | null; label: string }[];
}

export function masterOverviewRoutes(deps: Deps) {
  const r = Router();
  const { db } = deps;

  r.get("/overview", requireAnyPermission(...new Set(MASTERS.map((m) => m.permission))), async (req, res) => {
    const user = requireUser(req);
    const masters = MASTERS.filter((m) => user.permissions.has(m.permission));
    const sees = (p: Permission) => user.permissions.has(p);

    const [counts, attention, changes] = await Promise.all([
      Promise.all(masters.map(async (m) => ({ page: m.page, ...(await countOf(m.page)) }))),
      attentionList(sees),
      db.auditLog.findMany({
        where: { entityType: { in: masters.flatMap((m) => m.entities) }, action: { notIn: DAILY_WORK }, NOT: { action: { startsWith: "CUSTOMER_APPROVAL_" } }, result: "SUCCESS" },
        orderBy: { id: "desc" },
        take: CHANGES_SHOWN,
        // Never the old and new values: those belong to the Audit Trail and its own permission.
        select: { id: true, occurredAt: true, userName: true, action: true, entityType: true, entityId: true, recordRef: true },
      }),
    ]);
    res.json(
      ok({
        masters: counts,
        attention,
        changes: changes.map(({ entityType, ...c }) => ({ ...c, id: c.id.toString(), page: masters.find((m) => m.entities.includes(entityType))!.page })),
      }),
    );
  });

  /** Active and inactive records of a master; `inactive` is null when its records have no status. */
  async function countOf(page: string): Promise<{ active: number; inactive: number | null }> {
    const byStatus = async (count: (status: "ACTIVE" | "INACTIVE") => Promise<number>) => {
      const [active, inactive] = await Promise.all([count("ACTIVE"), count("INACTIVE")]);
      return { active, inactive };
    };
    switch (page) {
      case "product-master": return byStatus((status) => db.material.count({ where: { status } }));
      case "part-group-master": return byStatus((status) => db.partGroup.count({ where: { status } }));
      case "part-category-master": return byStatus((status) => db.partCategory.count({ where: { status } }));
      case "unit-of-measure": return byStatus((status) => db.unitOfMeasure.count({ where: { status } }));
      case "epc": {
        // Labels in use and void ones: a count of labels, not of stock.
        const [active, inactive] = await Promise.all([db.epcTag.count({ where: { status: { not: "VOID" } } }), db.epcTag.count({ where: { status: "VOID" } })]);
        return { active, inactive };
      }
      case "print-tool-master": return byStatus((status) => db.printTool.count({ where: { status } }));
      case "process": return byStatus((status) => db.process.count({ where: { status } }));
      case "routine-master": return byStatus((status) => db.routine.count({ where: { status } }));
      case "machine": return byStatus((status) => db.machine.count({ where: { isActive: status === "ACTIVE" } }));
      case "machine-category": return byStatus((status) => db.machineCategory.count({ where: { status } }));
      case "handheld-device": return { active: await db.handheldDevice.count(), inactive: null };
      case "shift-calendar": return byStatus((status) => db.shift.count({ where: { status } }));
      case "defect-master": return byStatus((status) => db.defectCode.count({ where: { status } }));
      case "inspection-template": return byStatus((status) => db.inspectionTemplate.count({ where: { status } }));
      case "reason-code": return byStatus((status) => db.reasonCode.count({ where: { status } }));
      case "colour-standard-master": return byStatus((status) => db.colourStandard.count({ where: { status } }));
      case "customer-master": return byStatus((status) => db.customer.count({ where: { status } }));
      case "end-user-master": return byStatus((status) => db.endUser.count({ where: { status } }));
      case "supplier-master": return byStatus((status) => db.supplier.count({ where: { status } }));
      case "warehouse-master": return byStatus((status) => db.warehouse.count({ where: { status } }));
      default: throw new Error(`No count for ${page}`);
    }
  }

  async function attentionList(sees: (p: Permission) => boolean): Promise<Attention[]> {
    const out: Attention[] = [];
    const add = (item: Omit<Attention, "count" | "records">, rows: { id?: string; label: string }[], count = rows.length) => {
      if (count) out.push({ ...item, count, records: rows.slice(0, RECORDS_SHOWN).map((x) => ({ id: x.id ?? null, label: x.label })) });
    };

    if (sees("planning.master.view")) {
      const [shifts, machines, processes, tools] = await Promise.all([
        db.shift.count({ where: { status: "ACTIVE" } }),
        db.machine.findMany({
          where: { isActive: true },
          orderBy: { code: "asc" },
          select: {
            code: true,
            processRates: { select: { processId: true } },
            category: { select: { id: true, code: true, name: true, status: true, processes: { select: { processId: true, process: { select: { status: true } } } }, _count: { select: { qualifications: true } } } },
          },
        }),
        db.process.findMany({ where: { status: "ACTIVE" }, orderBy: [{ sequence: "asc" }, { code: "asc" }], select: { id: true, name: true } }),
        db.printTool.findMany({ where: { status: "ACTIVE", artworkRevisionId: { not: null } }, orderBy: { code: "asc" }, select: { code: true, status: true, condition: true, verifiedAt: true, toolType: true, artworkRevisionId: true } }),
      ]);
      // schedule.service.ts NO_WORKING_TIME
      if (!shifts) add({ key: "no-shift", page: "shift-calendar", title: "No active shift", reason: "Without working time the Machine Schedule can't plan any Job Order.", action: "Set up the shifts" }, [], 1);
      // session.service.ts: a step starts by Check In on a machine that does its process.
      const done = new Set(machines.flatMap((m) => m.category.processes.map((p) => p.processId)));
      add({ key: "process-no-machine", page: "machine-category", title: "Processes no machine can do", reason: "A Job Order step of these processes can't be planned or checked in.", action: "Add the process to a machine category that has an active machine" }, processes.filter((p) => !done.has(p.id)).map((p) => ({ label: p.name })));
      // schedule.rules.ts NO_RATE
      add(
        { key: "machine-no-speed", page: "machine", title: "Machines without a speed", reason: "Auto schedule can't plan a process on a machine that has no speed for it.", action: "Enter the speed for every process of the machine" },
        machines.filter((m) => m.category.processes.some((p) => p.process.status === "ACTIVE" && !m.processRates.some((x) => x.processId === p.processId))).map((m) => ({ label: m.code })),
      );
      // session.service.ts NOT_QUALIFIED
      const noOperators = new Map(machines.filter((m) => !m.category._count.qualifications).map((m) => [m.category.id, m.category.name]));
      add({ key: "category-no-operator", page: "machine-category", title: "Machine categories without operators", reason: "Only users who may run any machine can check in on their machines.", action: "Choose the operators of the category" }, [...noOperators.values()].map((label) => ({ label })));
      // print-tools.routes.ts toolState()
      const state = (s: string) => tools.filter((t) => toolState(t, t.artworkRevisionId!) === s).map((t) => ({ label: t.code }));
      add({ key: "tool-damaged", page: "print-tool-master", title: "Damaged print tools", reason: "They are shown as not ready for the Job Orders of their artwork.", action: "Repair or retire the tool" }, state("DAMAGED"));
      add({ key: "tool-not-verified", page: "print-tool-master", title: "Print tools waiting for the pre-press check", reason: "They are shown as not ready for the Job Orders of their artwork.", action: "Check the tool against its artwork" }, state("NOT_VERIFIED"));
    }

    if (sees("bom.view")) {
      const noCategory = { status: "ACTIVE" as const, categoryId: null, partType: { not: "FINISHED_GOOD" as const } };
      const [materials, materialCount, warehouses] = await Promise.all([
        db.material.findMany({ where: noCategory, orderBy: { code: "asc" }, take: RECORDS_SHOWN, select: { id: true, code: true } }),
        db.material.count({ where: noCategory }),
        db.warehouse.findMany({ where: { status: "ACTIVE", locations: { none: { status: "ACTIVE" } } }, orderBy: { code: "asc" }, select: { code: true } }),
      ]);
      // PART_KIND_FIELDS (web) and templateFor() (qc/inspection.service.ts) follow the category.
      add({ key: "material-no-category", page: "product-master", title: "Raw materials without a category", reason: "The category decides their specification fields and the IQC template used at receiving.", action: "Choose the category" }, materials.map((m) => ({ id: m.id, label: m.code })), materialCount);
      // checkLocationRef()
      add({ key: "warehouse-no-location", page: "warehouse-master", title: "Warehouses without a location", reason: "Print tools, ink and rolls can't be placed there.", action: "Add a storage location" }, warehouses.map((w) => ({ label: w.code })));
    }

    if (sees("qc.defect.view") && !(await db.defectCode.count({ where: { status: "ACTIVE", appliesProduction: true } })))
      // waste.ts: RUNNING waste needs a defect
      add({ key: "no-production-defect", page: "defect-master", title: "No defect for production", reason: "Running waste can't be recorded on the floor without a defect.", action: "Add a defect that applies to production" }, [], 1);

    if (sees("qc.iqc.view")) {
      const templates = await db.inspectionTemplate.findMany({ where: { status: "ACTIVE", type: { in: ["IQC", "OQC"] } }, distinct: ["type"], select: { type: true } });
      // templateFor(): no template = a lot without checks
      add({ key: "no-inspection-template", page: "inspection-template", title: "Inspections without a template", reason: "Lots are checked in without any check to answer.", action: "Add a template" }, ["IQC", "OQC"].filter((t) => !templates.some((x) => x.type === t)).map((label) => ({ label })));
    }

    if (sees("planning.mrs.view")) {
      const used = await db.reasonCode.findMany({ where: { status: "ACTIVE" }, distinct: ["category"], select: { category: true } });
      const words = (c: string) => c.charAt(0) + c.slice(1).toLowerCase().replace(/_/g, " ");
      add({ key: "reason-empty", page: "reason-code", title: "Reason lists without a reason", reason: "There is nothing to choose where this reason is asked.", action: "Add a reason code" }, REASON_CATEGORIES.filter((c) => !used.some((x) => x.category === c)).map((c) => ({ label: words(c) })));
    }

    if (sees("qc.colour.view")) {
      const standards = await db.colourStandard.findMany({ where: { status: "ACTIVE" }, orderBy: { code: "asc" }, select: { id: true, code: true, currentRevNo: true, revisions: { select: { revisionNo: true, tolerance: true } } } });
      // colour.ts compareColour(): no tolerance = no pass / fail
      add(
        { key: "colour-no-tolerance", page: "colour-standard-master", title: "Colour standards without a tolerance", reason: "Readings show the colour difference but no pass or fail.", action: "Add the agreed tolerance in a new revision" },
        standards.filter((s) => s.revisions.find((x) => x.revisionNo === s.currentRevNo)?.tolerance == null).map((s) => ({ id: s.id, label: s.code })),
      );
    }
    return out;
  }

  return r;
}
