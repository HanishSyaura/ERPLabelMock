import type { DbOrTx } from "./prisma";

/** Full names of users by id, for lists that show who did something. */
export async function userNames(db: DbOrTx, ids: (string | null | undefined)[]) {
  const unique = [...new Set(ids.filter((x): x is string => !!x))];
  const users = unique.length ? await db.user.findMany({ where: { id: { in: unique } }, select: { id: true, fullName: true } }) : [];
  return new Map(users.map((u) => [u.id, u.fullName]));
}
