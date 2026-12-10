import { isIP } from 'node:net';
import type { FastifyRequest } from 'fastify';
import { clientAddress } from './http/client-address.js';
import type { Database } from './db/client.js';
import { auditLog } from './db/schema/index.js';

/** Only valid IPs are audited; a malformed forwarded address must not break a request. */
export const auditIp = (ip: string) => (isIP(ip) ? ip : null);

export type AuditChange = {
  action: string;
  entityType: string;
  /** Null when the action concerns no single row (AP-AUDIT-01: an audit log export). */
  entityId: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
};

/**
 * Appends an audit record: actor (signed-in user), action, object, time (database default) and
 * before/after data. Callers pass business fields only, never credentials or tokens.
 */
export async function recordAudit(db: Pick<Database, 'insert'>, request: FastifyRequest, change: AuditChange) {
  await recordAuditAs(db, { userId: request.auth?.user.id ?? null, ip: clientAddress(request) }, change);
}

/** The same record for work that runs outside a request handler (AP-038C2B archive import), with an explicit actor. */
export async function recordAuditAs(db: Pick<Database, 'insert'>, actor: { userId: string | null; ip: string | null }, change: AuditChange) {
  await db.insert(auditLog).values({
    actorUserId: actor.userId,
    action: change.action,
    entityType: change.entityType,
    entityId: change.entityId,
    metadata: { before: change.before, after: change.after },
    ipAddress: actor.ip ? auditIp(actor.ip) : null,
  });
}
