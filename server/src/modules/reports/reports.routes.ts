import { Router } from "express";
import { z } from "zod";
import type { Deps } from "../../deps";
import { DAY_KEY } from "../../lib/day";
import { errors } from "../../lib/errors";
import { ok, params, query } from "../../lib/http";
import { requirePermission } from "../../middleware/auth";
import { defaultRange, REPORTS, toCsv, type ReportKey } from "./reports.service";
import { trace } from "./trace.service";

const MAX_DAYS = 366;

/** Reports and traceability (mounted at /reports). */
export function reportRoutes(deps: Deps) {
  const r = Router();
  const { db } = deps;
  const VIEW = requirePermission("reports.view");
  const key = z.object({ key: z.enum(Object.keys(REPORTS) as [ReportKey, ...ReportKey[]]) });
  const day = z.string().regex(DAY_KEY, "Enter a date").refine((s) => !Number.isNaN(Date.parse(s)), "Enter a date");
  const range = (raw: { from?: string; to?: string }) => {
    const f = { ...defaultRange(deps.now()), ...raw };
    if (f.from > f.to) throw errors.validation([{ path: "from", message: "The start must be before the end" }]);
    if ((Date.parse(f.to) - Date.parse(f.from)) / 86_400_000 >= MAX_DAYS) throw errors.validation([{ path: "from", message: "Choose at most one year" }]);
    return f;
  };
  const build = async (req: Parameters<typeof query>[0]) => {
    const k = params(req, key).key;
    const f = range(query(req, z.object({ from: day.optional(), to: day.optional() })));
    return { key: k, title: REPORTS[k].title, ...f, ...(await REPORTS[k].run(db, f, deps.now())) };
  };

  r.get("/", VIEW, (_req, res) => {
    res.json(ok(Object.entries(REPORTS).map(([k, v]) => ({ key: k, title: v.title }))));
  });
  r.get("/trace", VIEW, async (req, res) => {
    const { code } = query(req, z.object({ code: z.string().trim().min(1, "Enter a number or lot").max(80) }));
    res.json(ok(await trace(db, code)));
  });
  r.get("/:key", VIEW, async (req, res) => {
    res.json(ok(await build(req)));
  });
  /** The same rows as CSV text; the page saves it as a file. */
  r.get("/:key/csv", requirePermission("reports.export"), async (req, res) => {
    const report = await build(req);
    res.json(ok({ fileName: `${report.key}_${report.from}_${report.to}.csv`, csv: toCsv(report) }));
  });
  return r;
}
