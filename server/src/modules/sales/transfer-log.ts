import type { DbOrTx, Tx } from "../../lib/prisma";
import type { Actor } from "../planning/orders.service";

/** Send / receive log between the demo modules and the MES. Rows are only added. */
export type DemoModule = "SALES" | "MES" | "WMS" | "PURCHASE";
export interface Transfer {
  from: DemoModule;
  to: DemoModule;
  message: string;
  source: { type: string; id: string; ref: string };
  target?: { type: string; id: string; ref: string };
  detail?: string | null;
}

export const logTransfer = (tx: Tx, a: Actor, t: Transfer, now: Date) =>
  tx.demoTransfer.create({
    data: {
      fromModule: t.from,
      toModule: t.to,
      message: t.message,
      sourceType: t.source.type,
      sourceId: t.source.id,
      sourceRef: t.source.ref,
      targetType: t.target?.type ?? null,
      targetId: t.target?.id ?? null,
      targetRef: t.target?.ref ?? null,
      detail: t.detail?.slice(0, 500) ?? null,
      userId: a.user.id,
      createdAt: now,
    },
  });

/** Everything sent from or to one record, newest first. */
export async function transferLog(db: DbOrTx, recordId: string) {
  const rows = await db.demoTransfer.findMany({ where: { OR: [{ sourceId: recordId }, { targetId: recordId }] }, orderBy: { id: "desc" }, take: 100 });
  const users = await db.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.userId))] } }, select: { id: true, fullName: true } });
  return rows.map((r) => ({
    id: r.id.toString(),
    from: r.fromModule,
    to: r.toModule,
    message: r.message,
    source: { type: r.sourceType, id: r.sourceId, ref: r.sourceRef },
    target: r.targetId ? { type: r.targetType!, id: r.targetId, ref: r.targetRef! } : null,
    detail: r.detail,
    at: r.createdAt,
    by: users.find((u) => u.id === r.userId)?.fullName ?? null,
  }));
}
