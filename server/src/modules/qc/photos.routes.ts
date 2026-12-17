import { Router } from "express";
import { z } from "zod";
import type { Deps } from "../../deps";
import { errors } from "../../lib/errors";
import { body, ok, query } from "../../lib/http";
import { userNames } from "../../lib/users";
import { requireAnyPermission } from "../../middleware/auth";
import { requireUser } from "../../middleware/context";
import { recordAudit } from "../audit/audit.service";
import { text } from "../masterdata/fields";

/**
 * Photo evidence (mounted at /qc/photos, end-user review 2026-12-17): photos
 * of a defect or finding, attached to exactly one IQC / OQC inspection, first
 * article / in-process inspection or NCR. The photo is uploaded first through
 * /files (own upload, not attached yet) and attached here; append-only.
 */
const target = z.object({ inspectionId: z.uuid().optional(), processInspectionId: z.uuid().optional(), ncrId: z.uuid().optional() });
const one = (t: z.infer<typeof target>) => {
  const set = Object.entries({ inspectionId: t.inspectionId, processInspectionId: t.processInspectionId, ncrId: t.ncrId }).filter(([, v]) => !!v);
  if (set.length !== 1) throw errors.validation([{ path: "inspectionId", message: "Attach the photo to one inspection or NCR" }]);
  return set[0] as ["inspectionId" | "processInspectionId" | "ncrId", string];
};

export function qualityPhotoRoutes(deps: Deps) {
  const r = Router();
  const { db } = deps;
  const VIEW = requireAnyPermission("qc.iqc.view", "qc.oqc.view", "qc.ipqc.view", "qc.ncr.view");
  const ADD = requireAnyPermission("qc.iqc.inspect", "qc.oqc.inspect", "qc.ipqc.inspect", "qc.ncr.manage");

  r.get("/", VIEW, async (req, res) => {
    const [key, id] = one(query(req, target));
    const rows = await db.qualityPhoto.findMany({ where: { [key]: id }, orderBy: { createdAt: "asc" }, include: { file: { select: { id: true, originalName: true, previewKind: true, thumbnailKey: true } } } });
    const names = await userNames(db, rows.map((x) => x.createdById));
    res.json(ok(rows.map((x) => ({ id: x.id, file: { id: x.file.id, name: x.file.originalName, previewKind: x.file.previewKind, hasThumbnail: !!x.file.thumbnailKey }, note: x.note, createdAt: x.createdAt, createdBy: names.get(x.createdById) ?? null }))));
  });

  r.post("/", ADD, async (req, res) => {
    const user = requireUser(req);
    const input = body(req, target.extend({ fileIds: z.array(z.uuid()).min(1, "Add a photo").max(10), note: text(300) }));
    const [key, id] = one(input);
    const now = deps.now();
    const rows = await db.$transaction(async (tx) => {
      const ref =
        key === "inspectionId"
          ? (await tx.qcInspection.findUnique({ where: { id }, select: { inspNo: true } }))?.inspNo
          : key === "processInspectionId"
            ? (await tx.processInspection.findUnique({ where: { id }, select: { inspNo: true } }))?.inspNo
            : (await tx.ncr.findUnique({ where: { id }, select: { ncrNo: true } }))?.ncrNo;
      if (!ref) throw errors.notFound(key === "ncrId" ? "NCR" : "Inspection");
      const files = await tx.storedFile.findMany({ where: { id: { in: input.fileIds } } });
      input.fileIds.forEach((f, i) => {
        const file = files.find((x) => x.id === f);
        // Only your own upload that belongs to nothing yet.
        if (!file || file.uploadedById !== user.id || file.attachedAt) throw errors.validation([{ path: `fileIds.${i}`, message: "Upload the photo again" }]);
        if (file.previewKind !== "image") throw errors.validation([{ path: `fileIds.${i}`, message: "Only photos (JPG or PNG)" }]);
      });
      const out = [];
      for (const fileId of input.fileIds) {
        await tx.storedFile.update({ where: { id: fileId }, data: { attachedAt: now } });
        out.push(await tx.qualityPhoto.create({ data: { fileId, [key]: id, note: input.note, createdAt: now, createdById: user.id } }));
      }
      await recordAudit(tx, req.ctx, { module: "qc", action: "QC_PHOTOS_ADDED", entityType: key === "ncrId" ? "ncr" : key === "inspectionId" ? "qc_inspection" : "process_inspection", entityId: id, recordRef: ref, next: { photos: input.fileIds.length }, remarks: input.note });
      return out;
    });
    res.status(201).json(ok(rows.map((x) => ({ id: x.id }))));
  });
  return r;
}
