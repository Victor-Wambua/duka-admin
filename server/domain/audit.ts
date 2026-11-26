import { all, run } from '../db/connection.js';
import type { Ctx } from './context.js';

export function audit(ctx: Ctx, entity: string, entityId: number, action: string, detail?: object) {
  run(
    ctx.db,
    'INSERT INTO audit_log (at, staff_id, entity, entity_id, action, detail) VALUES (?,?,?,?,?,?)',
    ctx.now(),
    ctx.actor.id,
    entity,
    entityId,
    action,
    detail ? JSON.stringify(detail) : null,
  );
}

export interface AuditEntry {
  id: number;
  at: number;
  action: string;
  detail: Record<string, unknown> | null;
  staffName: string | null;
}

export function auditFor(ctx: Pick<Ctx, 'db'>, entity: string, entityId: number): AuditEntry[] {
  const rows = all<{
    id: number;
    at: number;
    action: string;
    detail: string | null;
    staff_name: string | null;
  }>(
    ctx.db,
    `SELECT a.id, a.at, a.action, a.detail, s.name AS staff_name
       FROM audit_log a LEFT JOIN staff s ON s.id = a.staff_id
      WHERE a.entity = ? AND a.entity_id = ? ORDER BY a.id`,
    entity,
    entityId,
  );
  return rows.map((r) => ({
    id: r.id,
    at: r.at,
    action: r.action,
    detail: r.detail ? (JSON.parse(r.detail) as Record<string, unknown>) : null,
    staffName: r.staff_name,
  }));
}
