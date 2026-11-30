/**
 * Data access for projects and operations (docs/PROJECTS.md). Rows are
 * mapped to the shared API types here; the service decides who sees what.
 */
import {
  formatQuantity,
  parseQuantity,
  type ApprovalMethod,
  type AssignablePerson,
  type ChangeOrderApproval,
  type ChangeOrderBilling,
  type ChangeOrderLine,
  type ChangeOrderStatus,
  type ChangeOrderSummary,
  type Cost,
  type CostCategory,
  type Material,
  type MaterialStatus,
  type MemberRole,
  type Milestone,
  type Payment,
  type PaymentItemKind,
  type PaymentMethod,
  type PersonRef,
  type ProjectEvent,
  type ProjectEventKind,
  type ProjectListItem,
  type ProjectMember,
  type ProjectReference,
  type ProjectStatus,
  type ProjectTask,
  type ProjectUpdate,
  type ReferenceKind,
  type Role,
  type ScheduleEntry,
  type ScheduleStatus,
  type ScopeItem,
  type TaskKind,
  type TaskStatus,
  type UpdateKind,
  type Vendor,
  type VendorKind,
  type LineKind,
} from '@velluto/shared';
import type { Queryable } from '../db/transaction.js';
import { cleanIp } from '../identity/sessions.js';
import type { RequestMeta } from '../identity/service.js';
import { propertyAddress, type PropertyRow } from '../customers/store.js';
import type { ProjectListQuery } from './schemas.js';

/** A calendar date column as YYYY-MM-DD. */
const day = (col: string) => `to_char(${col}, 'YYYY-MM-DD')`;
const person = (id: string | null, name: string | null): PersonRef | null => (id ? { id, fullName: name ?? '' } : null);
const iso = (d: Date | null) => d?.toISOString() ?? null;
const qty = (q: string) => formatQuantity(parseQuantity(q) ?? 0);

// ---------------------------------------------------------------------------
// Projects
// ---------------------------------------------------------------------------

export interface ProjectRow {
  id: string;
  number: number;
  title: string;
  status: ProjectStatus;
  customer_id: string;
  customer_number: number;
  customer_name: string;
  customer_email: string | null;
  customer_phone: string | null;
  opportunity_id: string;
  opportunity_title: string;
  opportunity_status: 'open' | 'won' | 'lost';
  estimate_id: string;
  estimate_number: number;
  estimate_version_id: string;
  estimate_version: number;
  accepted_at: Date;
  signer_name: string;
  accepted_subtotal: string;
  accepted_discount: string;
  accepted_tax: string;
  accepted_total: string;
  property_id: string | null;
  project_manager_user_id: string | null;
  project_manager_name: string | null;
  start_on: string | null;
  target_completion_on: string | null;
  notes: string | null;
  original_contract_cents: string;
  original_tax_cents: string;
  original_revenue_cents: string;
  duplicate_reason: string | null;
  duplicate_authorized_by: string | null;
  duplicate_authorized_by_name: string | null;
  completed_at: Date | null;
  completion_signed_by: string | null;
  completion_signed_on: string | null;
  completion_note: string | null;
  cancelled_at: Date | null;
  cancel_reason: string | null;
  created_by: string | null;
  created_by_name: string | null;
  created_at: Date;
  updated_at: Date;
}

const SELECT_PROJECT = `
  SELECT p.id, p.number, p.title, p.status,
         p.customer_id, c.number AS customer_number, c.name AS customer_name, c.email AS customer_email, c.phone AS customer_phone,
         p.opportunity_id, o.title AS opportunity_title, o.status AS opportunity_status,
         p.estimate_id, e.number AS estimate_number, p.estimate_version_id, ev.version AS estimate_version,
         a.accepted_at, a.signer_name, a.subtotal_cents AS accepted_subtotal, a.discount_cents AS accepted_discount,
         a.tax_cents AS accepted_tax, a.total_cents AS accepted_total,
         p.property_id, p.project_manager_user_id, pm.full_name AS project_manager_name,
         ${day('p.start_on')} AS start_on, ${day('p.target_completion_on')} AS target_completion_on, p.notes,
         p.original_contract_cents, p.original_tax_cents, p.original_revenue_cents,
         p.duplicate_reason, p.duplicate_authorized_by, da.full_name AS duplicate_authorized_by_name,
         p.completed_at, p.completion_signed_by, ${day('p.completion_signed_on')} AS completion_signed_on, p.completion_note,
         p.cancelled_at, p.cancel_reason, p.created_by, cb.full_name AS created_by_name, p.created_at, p.updated_at
    FROM projects p
    JOIN customers c ON c.id = p.customer_id
    JOIN opportunities o ON o.id = p.opportunity_id
    JOIN estimates e ON e.id = p.estimate_id
    JOIN estimate_versions ev ON ev.id = p.estimate_version_id
    JOIN estimate_acceptances a ON a.version_id = p.estimate_version_id
    LEFT JOIN users pm ON pm.id = p.project_manager_user_id
    LEFT JOIN users da ON da.id = p.duplicate_authorized_by
    LEFT JOIN users cb ON cb.id = p.created_by`;

export async function findProject(db: Queryable, id: string, opts: { forUpdate?: boolean } = {}): Promise<ProjectRow | null> {
  if (opts.forUpdate) await db.query('SELECT 1 FROM projects WHERE id = $1 FOR UPDATE', [id]);
  const { rows } = await db.query<ProjectRow>(`${SELECT_PROJECT} WHERE p.id = $1`, [id]);
  return rows[0] ?? null;
}

export interface NewProject {
  customerId: string;
  opportunityId: string;
  estimateId: string;
  estimateVersionId: string;
  propertyId: string | null;
  title: string;
  projectManagerUserId: string | null;
  startOn: string | null;
  targetCompletionOn: string | null;
  originalContractCents: number;
  originalTaxCents: number;
  duplicateReason: string | null;
  duplicateAuthorizedBy: string | null;
  createdBy: string;
}

export async function insertProject(db: Queryable, p: NewProject): Promise<{ id: string; number: number }> {
  const { rows } = await db.query<{ id: string; number: number }>(
    `INSERT INTO projects (customer_id, opportunity_id, estimate_id, estimate_version_id, property_id, title, project_manager_user_id,
                           start_on, target_completion_on, original_contract_cents, original_tax_cents, original_revenue_cents,
                           duplicate_reason, duplicate_authorized_by, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $10::bigint - $11::bigint, $12, $13, $14)
     RETURNING id, number`,
    [
      p.customerId, p.opportunityId, p.estimateId, p.estimateVersionId, p.propertyId, p.title, p.projectManagerUserId,
      p.startOn, p.targetCompletionOn, p.originalContractCents, p.originalTaxCents, p.duplicateReason, p.duplicateAuthorizedBy, p.createdBy,
    ],
  );
  return rows[0]!;
}

export const PROJECT_COLUMNS = {
  title: 'title',
  status: 'status',
  projectManagerUserId: 'project_manager_user_id',
  propertyId: 'property_id',
  startOn: 'start_on',
  targetCompletionOn: 'target_completion_on',
  notes: 'notes',
  completedAt: 'completed_at',
  completionSignedBy: 'completion_signed_by',
  completionSignedOn: 'completion_signed_on',
  completionNote: 'completion_note',
  cancelledAt: 'cancelled_at',
  cancelReason: 'cancel_reason',
} as const;
export type ProjectField = keyof typeof PROJECT_COLUMNS;

export async function updateProject(db: Queryable, id: string, fields: Partial<Record<ProjectField, unknown>>): Promise<void> {
  const keys = Object.keys(fields) as ProjectField[];
  const sets = keys.map((k, i) => `${PROJECT_COLUMNS[k]} = $${i + 2}`);
  await db.query(`UPDATE projects SET ${[...sets, 'updated_at = now()'].join(', ')} WHERE id = $1`, [id, ...keys.map((k) => fields[k])]);
}

export async function touchProject(db: Queryable, id: string): Promise<void> {
  await db.query('UPDATE projects SET updated_at = now() WHERE id = $1', [id]);
}

/** Projects started from an estimate, oldest first. */
export async function projectsForEstimate(db: Queryable, estimateId: string): Promise<{ id: string; number: number; title: string; status: ProjectStatus }[]> {
  const { rows } = await db.query('SELECT id, number, title, status FROM projects WHERE estimate_id = $1 ORDER BY number', [estimateId]);
  return rows;
}

export async function projectRefsWhere(db: Queryable, column: 'opportunity_id' | 'customer_id' | 'estimate_id', id: string) {
  const { rows } = await db.query<{ id: string; number: number; title: string; status: ProjectStatus }>(
    `SELECT id, number, title, status FROM projects WHERE ${column} = $1 ORDER BY number DESC`,
    [id],
  );
  return rows;
}

const STATUS_FILTER: Record<string, string> = {
  active: `p.status NOT IN ('completed', 'cancelled')`,
  completed: `p.status = 'completed'`,
  cancelled: `p.status = 'cancelled'`,
};

/** Money per project: revised contract and payments received (non-void). */
const MONEY_SQL = `
  LEFT JOIN LATERAL (
    SELECT coalesce(sum(co.total_cents) FILTER (WHERE co.status = 'approved'), 0) AS approved
      FROM change_orders co WHERE co.project_id = p.id) cos ON true
  LEFT JOIN LATERAL (
    SELECT coalesce(sum(pay.amount_cents) FILTER (WHERE pay.voided_at IS NULL), 0) AS paid
      FROM project_payments pay WHERE pay.project_id = p.id) pays ON true`;

export async function listProjects(
  db: Queryable,
  q: ProjectListQuery,
  ctx: { userId: string; fieldOnly: boolean },
): Promise<{ items: ProjectListItem[]; total: number }> {
  const params: unknown[] = [];
  const p = (v: unknown) => {
    params.push(v);
    return `$${params.length}`;
  };
  const filters: string[] = [];
  if (STATUS_FILTER[q.status]) filters.push(STATUS_FILTER[q.status]!);
  else if (q.status !== 'all') filters.push(`p.status = ${p(q.status)}`);
  if (ctx.fieldOnly || q.mine === 'true') {
    const me = p(ctx.userId);
    filters.push(
      ctx.fieldOnly
        ? `EXISTS (SELECT 1 FROM project_members m WHERE m.project_id = p.id AND m.user_id = ${me})`
        : `(p.project_manager_user_id = ${me} OR EXISTS (SELECT 1 FROM project_members m WHERE m.project_id = p.id AND m.user_id = ${me}))`,
    );
  }
  if (q.customer) filters.push(`p.customer_id = ${p(q.customer)}`);
  if (q.opportunity) filters.push(`p.opportunity_id = ${p(q.opportunity)}`);
  if (q.estimate) filters.push(`p.estimate_id = ${p(q.estimate)}`);
  if (q.q) {
    const like = p(`%${q.q.replace(/[\\%_]/g, '\\$&')}%`);
    const alternatives = [`p.title ILIKE ${like}`, `c.name ILIKE ${like}`, `c.company_name ILIKE ${like}`];
    const number = /^p?-?\s*(\d{1,9})$/i.exec(q.q)?.[1];
    if (number) alternatives.push(`p.number = ${p(Number(number))}`);
    filters.push(`(${alternatives.join(' OR ')})`);
  }
  const where = filters.length ? `WHERE ${filters.join(' AND ')}` : '';
  const { rows } = await db.query<{
    id: string;
    number: number;
    title: string;
    status: ProjectStatus;
    customer_id: string;
    customer_number: number;
    customer_name: string;
    opportunity_id: string;
    opportunity_title: string;
    estimate_id: string;
    estimate_number: number;
    estimate_version: number;
    pm_id: string | null;
    pm_name: string | null;
    start_on: string | null;
    target_completion_on: string | null;
    open_tasks: number;
    open_punch: number;
    next_visit: Date | null;
    revised: string;
    paid: string;
    created_at: Date;
    updated_at: Date;
    full_count: number;
  }>(
    `SELECT p.id, p.number, p.title, p.status, p.customer_id, c.number AS customer_number, c.name AS customer_name,
            p.opportunity_id, o.title AS opportunity_title, p.estimate_id, e.number AS estimate_number, ev.version AS estimate_version,
            p.project_manager_user_id AS pm_id, pm.full_name AS pm_name,
            ${day('p.start_on')} AS start_on, ${day('p.target_completion_on')} AS target_completion_on,
            (SELECT count(*)::int FROM project_tasks t WHERE t.project_id = p.id AND t.kind = 'task' AND t.status IN ('open', 'in_progress')) AS open_tasks,
            (SELECT count(*)::int FROM project_tasks t WHERE t.project_id = p.id AND t.kind = 'punch' AND t.status IN ('submitted', 'open', 'in_progress')) AS open_punch,
            (SELECT min(s.starts_at) FROM project_schedule_entries s WHERE s.project_id = p.id AND s.status = 'scheduled' AND s.ends_at > now()) AS next_visit,
            p.original_contract_cents + cos.approved AS revised, pays.paid,
            p.created_at, p.updated_at, count(*) OVER()::int AS full_count
       FROM projects p
       JOIN customers c ON c.id = p.customer_id
       JOIN opportunities o ON o.id = p.opportunity_id
       JOIN estimates e ON e.id = p.estimate_id
       JOIN estimate_versions ev ON ev.id = p.estimate_version_id
       LEFT JOIN users pm ON pm.id = p.project_manager_user_id
       ${MONEY_SQL}
       ${where}
      ORDER BY (p.status IN ('completed', 'cancelled')), p.target_completion_on NULLS LAST, p.number DESC
      LIMIT ${p(q.limit)} OFFSET ${p(q.offset)}`,
    params,
  );
  const money = !ctx.fieldOnly;
  return {
    total: rows[0]?.full_count ?? 0,
    items: rows.map((r) => ({
      id: r.id,
      number: r.number,
      title: r.title,
      status: r.status,
      customer: { id: r.customer_id, number: r.customer_number, name: r.customer_name },
      opportunity: { id: r.opportunity_id, title: r.opportunity_title },
      estimate: { id: r.estimate_id, number: r.estimate_number, version: r.estimate_version },
      projectManager: person(r.pm_id, r.pm_name),
      startOn: r.start_on,
      targetCompletionOn: r.target_completion_on,
      openTasks: r.open_tasks,
      openPunchItems: r.open_punch,
      nextVisitAt: iso(r.next_visit),
      revisedContractCents: money ? Number(r.revised) : null,
      outstandingCents: money ? Number(r.revised) - Number(r.paid) : null,
      createdAt: r.created_at.toISOString(),
      updatedAt: r.updated_at.toISOString(),
    })),
  };
}

// ---------------------------------------------------------------------------
// People and members
// ---------------------------------------------------------------------------

/** Active staff in the given roles. */
export async function activeUsers(db: Queryable, roles: Role[]): Promise<AssignablePerson[]> {
  const { rows } = await db.query<{ id: string; full_name: string; role: Role }>(
    `SELECT id, full_name, role FROM users WHERE status = 'active' AND role = ANY($1) ORDER BY full_name`,
    [roles],
  );
  return rows.map((r) => ({ id: r.id, fullName: r.full_name, role: r.role }));
}

export async function findUser(db: Queryable, id: string): Promise<{ id: string; fullName: string; role: Role; status: string } | null> {
  const { rows } = await db.query<{ id: string; full_name: string; role: Role; status: string }>('SELECT id, full_name, role, status FROM users WHERE id = $1', [id]);
  const r = rows[0];
  return r ? { id: r.id, fullName: r.full_name, role: r.role, status: r.status } : null;
}

export async function listMembers(db: Queryable, projectId: string): Promise<ProjectMember[]> {
  const { rows } = await db.query<{ user_id: string; full_name: string; user_role: Role; role: MemberRole; added_at: Date }>(
    `SELECT m.user_id, u.full_name, u.role AS user_role, m.role, m.added_at
       FROM project_members m JOIN users u ON u.id = m.user_id
      WHERE m.project_id = $1
      ORDER BY array_position(ARRAY['project_manager', 'lead_installer', 'designer', 'installer', 'other'], m.role), u.full_name`,
    [projectId],
  );
  return rows.map((r) => ({ user: { id: r.user_id, fullName: r.full_name, role: r.user_role }, role: r.role, addedAt: r.added_at.toISOString() }));
}

export async function isMember(db: Queryable, projectId: string, userId: string): Promise<boolean> {
  const { rowCount } = await db.query('SELECT 1 FROM project_members WHERE project_id = $1 AND user_id = $2', [projectId, userId]);
  return (rowCount ?? 0) > 0;
}

/** Adds a member; returns false when they already were one. */
export async function insertMember(db: Queryable, projectId: string, userId: string, role: MemberRole, addedBy: string): Promise<boolean> {
  const { rowCount } = await db.query(
    `INSERT INTO project_members (project_id, user_id, role, added_by) VALUES ($1, $2, $3, $4) ON CONFLICT (project_id, user_id) DO NOTHING`,
    [projectId, userId, role, addedBy],
  );
  return (rowCount ?? 0) > 0;
}

export async function setMemberRole(db: Queryable, projectId: string, userId: string, role: MemberRole): Promise<void> {
  await db.query('UPDATE project_members SET role = $3 WHERE project_id = $1 AND user_id = $2', [projectId, userId, role]);
}

export async function deleteMember(db: Queryable, projectId: string, userId: string): Promise<boolean> {
  const { rowCount } = await db.query('DELETE FROM project_members WHERE project_id = $1 AND user_id = $2', [projectId, userId]);
  return (rowCount ?? 0) > 0;
}

/** Open tasks and upcoming visits that still name this person. */
export async function memberCommitments(db: Queryable, projectId: string, userId: string): Promise<{ tasks: number; visits: number }> {
  const { rows } = await db.query<{ tasks: number; visits: number }>(
    `SELECT (SELECT count(*)::int FROM project_tasks WHERE project_id = $1 AND assignee_user_id = $2 AND status IN ('submitted', 'open', 'in_progress')) AS tasks,
            (SELECT count(*)::int FROM project_schedule_entries s JOIN project_schedule_assignees a ON a.entry_id = s.id
              WHERE s.project_id = $1 AND a.user_id = $2 AND s.status = 'scheduled' AND s.ends_at > now()) AS visits`,
    [projectId, userId],
  );
  return rows[0]!;
}

// ---------------------------------------------------------------------------
// Scope
// ---------------------------------------------------------------------------

export interface NewScopeItem {
  source: 'estimate' | 'change_order';
  estimateItemId: string | null;
  changeOrderId: string | null;
  sectionTitle: string;
  sectionKind: ScopeItem['sectionKind'];
  kind: LineKind;
  catalogItemId: string | null;
  name: string;
  description: string | null;
  quantity: string;
  unit: string;
  unitPriceCents: number;
  amountCents: number;
  taxable: boolean;
}

/** Appends scope items after the existing ones; returns their ids in order. */
export async function appendScope(db: Queryable, projectId: string, items: NewScopeItem[]): Promise<string[]> {
  const { rows: [start] } = await db.query<{ next: number }>('SELECT coalesce(max(position) + 1, 0)::int AS next FROM project_scope_items WHERE project_id = $1', [projectId]);
  const ids: string[] = [];
  for (const [i, s] of items.entries()) {
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO project_scope_items (project_id, position, source, estimate_item_id, change_order_id, section_title, section_kind, kind,
                                        catalog_item_id, name, description, quantity, unit, unit_price_cents, amount_cents, taxable)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16) RETURNING id`,
      [projectId, start!.next + i, s.source, s.estimateItemId, s.changeOrderId, s.sectionTitle, s.sectionKind, s.kind, s.catalogItemId, s.name, s.description, s.quantity, s.unit, s.unitPriceCents, s.amountCents, s.taxable],
    );
    ids.push(rows[0]!.id);
  }
  return ids;
}

export async function listScope(db: Queryable, projectId: string): Promise<ScopeItem[]> {
  const { rows } = await db.query<{
    id: string;
    position: number;
    source: 'estimate' | 'change_order';
    co_number: number | null;
    section_title: string;
    section_kind: ScopeItem['sectionKind'];
    kind: LineKind;
    name: string;
    description: string | null;
    quantity: string;
    unit: string;
    taxable: boolean;
    unit_price_cents: string;
    amount_cents: string;
  }>(
    `SELECT s.id, s.position, s.source, co.number AS co_number, s.section_title, s.section_kind, s.kind, s.name, s.description,
            s.quantity::text, s.unit, s.taxable, s.unit_price_cents, s.amount_cents
       FROM project_scope_items s LEFT JOIN change_orders co ON co.id = s.change_order_id
      WHERE s.project_id = $1 ORDER BY s.position`,
    [projectId],
  );
  return rows.map((r) => ({
    id: r.id,
    position: r.position,
    source: r.source,
    changeOrderNumber: r.co_number,
    sectionTitle: r.section_title,
    sectionKind: r.section_kind,
    kind: r.kind,
    name: r.name,
    description: r.description,
    quantity: qty(r.quantity),
    unit: r.unit,
    taxable: r.taxable,
    unitPriceCents: Number(r.unit_price_cents),
    amountCents: Number(r.amount_cents),
  }));
}

/** The accepted lines of an estimate version, in proposal order, with their section. */
export async function acceptedLines(db: Queryable, versionId: string, selectedIds: string[]) {
  const { rows } = await db.query<{
    id: string;
    section_title: string;
    section_kind: 'included' | 'optional' | 'choice';
    kind: LineKind;
    catalog_item_id: string | null;
    name: string;
    description: string | null;
    quantity: string;
    unit: string;
    unit_price_cents: string;
    taxable: boolean;
  }>(
    `SELECT i.id, s.title AS section_title, s.kind AS section_kind, i.kind, i.catalog_item_id, i.name, i.description,
            i.quantity::text, i.unit, i.unit_price_cents, i.taxable
       FROM estimate_items i JOIN estimate_sections s ON s.id = i.section_id
      WHERE i.version_id = $1 AND i.id = ANY($2::uuid[])
      ORDER BY s.position, i.position`,
    [versionId, selectedIds],
  );
  return rows;
}

export async function findAcceptanceFor(db: Queryable, versionId: string) {
  const { rows } = await db.query<{ selected_item_ids: string[]; total_cents: string; tax_cents: string; payments: { kind: 'deposit' | 'progress' | 'final'; label: string; due: string | null; amountCents: number }[] }>(
    'SELECT selected_item_ids, total_cents, tax_cents, payments FROM estimate_acceptances WHERE version_id = $1',
    [versionId],
  );
  return rows[0] ?? null;
}

// ---------------------------------------------------------------------------
// Milestones and tasks
// ---------------------------------------------------------------------------

export async function listMilestones(db: Queryable, projectId: string): Promise<Milestone[]> {
  const { rows } = await db.query<{ id: string; position: number; title: string; due_on: string | null; completed_at: Date | null; completed_by: string | null; completed_by_name: string | null }>(
    `SELECT m.id, m.position, m.title, ${day('m.due_on')} AS due_on, m.completed_at, m.completed_by, u.full_name AS completed_by_name
       FROM project_milestones m LEFT JOIN users u ON u.id = m.completed_by
      WHERE m.project_id = $1 ORDER BY m.position, m.created_at`,
    [projectId],
  );
  return rows.map((r) => ({ id: r.id, position: r.position, title: r.title, dueOn: r.due_on, completedAt: iso(r.completed_at), completedBy: person(r.completed_by, r.completed_by_name) }));
}

export async function insertMilestone(db: Queryable, projectId: string, m: { title: string; dueOn: string | null }): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO project_milestones (project_id, position, title, due_on)
     VALUES ($1, (SELECT coalesce(max(position) + 1, 0) FROM project_milestones WHERE project_id = $1), $2, $3) RETURNING id`,
    [projectId, m.title, m.dueOn],
  );
  return rows[0]!.id;
}

export async function findMilestone(db: Queryable, projectId: string, id: string) {
  const { rows } = await db.query<{ id: string; title: string; position: number; due_on: string | null; completed_at: Date | null }>(
    `SELECT id, title, position, ${day('due_on')} AS due_on, completed_at FROM project_milestones WHERE project_id = $1 AND id = $2 FOR UPDATE`,
    [projectId, id],
  );
  return rows[0] ?? null;
}

export async function updateMilestone(db: Queryable, id: string, f: { title?: string; dueOn?: string | null; position?: number; completedBy?: string | null }): Promise<void> {
  const sets: string[] = [];
  const params: unknown[] = [id];
  const set = (col: string, v: unknown) => {
    params.push(v);
    sets.push(`${col} = $${params.length}`);
  };
  if (f.title !== undefined) set('title', f.title);
  if (f.dueOn !== undefined) set('due_on', f.dueOn);
  if (f.position !== undefined) set('position', f.position);
  if (f.completedBy !== undefined) {
    if (f.completedBy === null) sets.push('completed_at = NULL', 'completed_by = NULL');
    else {
      set('completed_by', f.completedBy);
      sets.push('completed_at = now()');
    }
  }
  await db.query(`UPDATE project_milestones SET ${[...sets, 'updated_at = now()'].join(', ')} WHERE id = $1`, params);
}

interface TaskRow {
  id: string;
  kind: TaskKind;
  milestone_id: string | null;
  title: string;
  description: string | null;
  location: string | null;
  assignee_user_id: string | null;
  assignee_name: string | null;
  due_on: string | null;
  status: TaskStatus;
  completed_at: Date | null;
  completed_by: string | null;
  completed_by_name: string | null;
  created_by: string | null;
  created_by_name: string | null;
  created_at: Date;
  updated_at: Date;
}

const SELECT_TASK = `
  SELECT t.id, t.kind, t.milestone_id, t.title, t.description, t.location, t.assignee_user_id, a.full_name AS assignee_name,
         ${day('t.due_on')} AS due_on, t.status, t.completed_at, t.completed_by, cu.full_name AS completed_by_name,
         t.created_by, cb.full_name AS created_by_name, t.created_at, t.updated_at
    FROM project_tasks t
    LEFT JOIN users a ON a.id = t.assignee_user_id
    LEFT JOIN users cu ON cu.id = t.completed_by
    LEFT JOIN users cb ON cb.id = t.created_by`;

const toTask = (r: TaskRow): ProjectTask => ({
  id: r.id,
  kind: r.kind,
  milestoneId: r.milestone_id,
  title: r.title,
  description: r.description,
  location: r.location,
  assignee: person(r.assignee_user_id, r.assignee_name),
  dueOn: r.due_on,
  status: r.status,
  completedAt: iso(r.completed_at),
  completedBy: person(r.completed_by, r.completed_by_name),
  createdBy: person(r.created_by, r.created_by_name),
  createdAt: r.created_at.toISOString(),
  updatedAt: r.updated_at.toISOString(),
});

export async function listTasks(db: Queryable, projectId: string): Promise<ProjectTask[]> {
  const { rows } = await db.query<TaskRow>(
    `${SELECT_TASK} WHERE t.project_id = $1
      ORDER BY t.kind, array_position(ARRAY['submitted', 'in_progress', 'open', 'done', 'cancelled'], t.status), t.due_on NULLS LAST, t.created_at`,
    [projectId],
  );
  return rows.map(toTask);
}

export async function findTask(db: Queryable, projectId: string, id: string): Promise<ProjectTask | null> {
  await db.query('SELECT 1 FROM project_tasks WHERE id = $1 FOR UPDATE', [id]);
  const { rows } = await db.query<TaskRow>(`${SELECT_TASK} WHERE t.project_id = $1 AND t.id = $2`, [projectId, id]);
  return rows[0] ? toTask(rows[0]) : null;
}

export async function insertTask(
  db: Queryable,
  projectId: string,
  t: { kind: TaskKind; status?: TaskStatus; title: string; description: string | null; location: string | null; assigneeUserId: string | null; milestoneId: string | null; dueOn: string | null; createdBy: string },
): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO project_tasks (project_id, kind, status, title, description, location, assignee_user_id, milestone_id, due_on, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
    [projectId, t.kind, t.status ?? 'open', t.title, t.description, t.location, t.assigneeUserId, t.milestoneId, t.dueOn, t.createdBy],
  );
  return rows[0]!.id;
}

const TASK_COLUMNS = { title: 'title', description: 'description', location: 'location', assigneeUserId: 'assignee_user_id', milestoneId: 'milestone_id', dueOn: 'due_on', status: 'status' } as const;
export type TaskField = keyof typeof TASK_COLUMNS;

export async function updateTask(db: Queryable, id: string, fields: Partial<Record<TaskField, unknown>>, completedBy?: string | null): Promise<void> {
  const keys = Object.keys(fields) as TaskField[];
  const params: unknown[] = [id, ...keys.map((k) => fields[k])];
  const sets = keys.map((k, i) => `${TASK_COLUMNS[k]} = $${i + 2}`);
  if (completedBy !== undefined) {
    if (completedBy === null) sets.push('completed_at = NULL', 'completed_by = NULL');
    else {
      params.push(completedBy);
      sets.push('completed_at = now()', `completed_by = $${params.length}`);
    }
  }
  await db.query(`UPDATE project_tasks SET ${[...sets, 'updated_at = now()'].join(', ')} WHERE id = $1`, params);
}

export async function openWork(db: Queryable, projectId: string): Promise<{ tasks: number; punch: number; submitted: number; pendingChangeOrders: number }> {
  const { rows } = await db.query<{ tasks: number; punch: number; submitted: number; pending: number }>(
    `SELECT (SELECT count(*)::int FROM project_tasks WHERE project_id = $1 AND kind = 'task' AND status IN ('open', 'in_progress')) AS tasks,
            (SELECT count(*)::int FROM project_tasks WHERE project_id = $1 AND kind = 'punch' AND status IN ('open', 'in_progress')) AS punch,
            (SELECT count(*)::int FROM project_tasks WHERE project_id = $1 AND kind = 'punch' AND status = 'submitted') AS submitted,
            (SELECT count(*)::int FROM change_orders WHERE project_id = $1 AND status IN ('draft', 'sent')) AS pending`,
    [projectId],
  );
  return { tasks: rows[0]!.tasks, punch: rows[0]!.punch, submitted: rows[0]!.submitted, pendingChangeOrders: rows[0]!.pending };
}

// ---------------------------------------------------------------------------
// Schedule
// ---------------------------------------------------------------------------

export async function listSchedule(db: Queryable, projectId: string, entryId?: string): Promise<ScheduleEntry[]> {
  const { rows } = await db.query<{ id: string; title: string; starts_at: Date; ends_at: Date; status: ScheduleStatus; notes: string | null; crew: { id: string; fullName: string }[] }>(
    `SELECT s.id, s.title, s.starts_at, s.ends_at, s.status, s.notes,
            coalesce((SELECT json_agg(json_build_object('id', u.id, 'fullName', u.full_name) ORDER BY u.full_name)
                        FROM project_schedule_assignees a JOIN users u ON u.id = a.user_id WHERE a.entry_id = s.id), '[]') AS crew
       FROM project_schedule_entries s
      WHERE s.project_id = $1 ${entryId ? 'AND s.id = $2' : ''}
      ORDER BY s.starts_at, s.created_at`,
    entryId ? [projectId, entryId] : [projectId],
  );
  return rows.map((r) => ({ id: r.id, title: r.title, startsAt: r.starts_at.toISOString(), endsAt: r.ends_at.toISOString(), status: r.status, notes: r.notes, crew: r.crew }));
}

export async function insertScheduleEntry(db: Queryable, projectId: string, e: { title: string; startsAt: string; endsAt: string; notes: string | null; createdBy: string }): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO project_schedule_entries (project_id, title, starts_at, ends_at, notes, created_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [projectId, e.title, e.startsAt, e.endsAt, e.notes, e.createdBy],
  );
  return rows[0]!.id;
}

export async function updateScheduleEntry(db: Queryable, id: string, f: { title?: string; startsAt?: string; endsAt?: string; notes?: string | null; status?: ScheduleStatus }): Promise<void> {
  const cols: Record<string, string> = { title: 'title', startsAt: 'starts_at', endsAt: 'ends_at', notes: 'notes', status: 'status' };
  const keys = Object.keys(f).filter((k) => f[k as keyof typeof f] !== undefined);
  const sets = keys.map((k, i) => `${cols[k]} = $${i + 2}`);
  await db.query(`UPDATE project_schedule_entries SET ${[...sets, 'updated_at = now()'].join(', ')} WHERE id = $1`, [id, ...keys.map((k) => f[k as keyof typeof f])]);
}

export async function setCrew(db: Queryable, entryId: string, userIds: string[]): Promise<void> {
  await db.query('DELETE FROM project_schedule_assignees WHERE entry_id = $1 AND NOT (user_id = ANY($2::uuid[]))', [entryId, userIds]);
  await db.query('INSERT INTO project_schedule_assignees (entry_id, user_id) SELECT $1, unnest($2::uuid[]) ON CONFLICT DO NOTHING', [entryId, userIds]);
}

/** Other scheduled visits that overlap the given time for any of these people. */
export async function scheduleConflicts(db: Queryable, userIds: string[], startsAt: string, endsAt: string, exceptEntryId: string | null) {
  if (!userIds.length) return [];
  const { rows } = await db.query<{ user_name: string; title: string; project_number: number; starts_at: Date; ends_at: Date }>(
    `SELECT u.full_name AS user_name, s.title, p.number AS project_number, s.starts_at, s.ends_at
       FROM project_schedule_entries s
       JOIN project_schedule_assignees a ON a.entry_id = s.id
       JOIN users u ON u.id = a.user_id
       JOIN projects p ON p.id = s.project_id
      WHERE a.user_id = ANY($1::uuid[]) AND s.status = 'scheduled' AND s.starts_at < $3 AND s.ends_at > $2
        AND s.id IS DISTINCT FROM $4::uuid
      ORDER BY s.starts_at, u.full_name`,
    [userIds, startsAt, endsAt, exceptEntryId],
  );
  return rows;
}

export async function scheduleEntryRow(db: Queryable, projectId: string, id: string) {
  const { rows } = await db.query<{ id: string; title: string; starts_at: Date; ends_at: Date; status: ScheduleStatus; notes: string | null }>(
    'SELECT id, title, starts_at, ends_at, status, notes FROM project_schedule_entries WHERE project_id = $1 AND id = $2 FOR UPDATE',
    [projectId, id],
  );
  return rows[0] ?? null;
}

// ---------------------------------------------------------------------------
// Vendors and materials
// ---------------------------------------------------------------------------

interface VendorRow {
  id: string;
  kind: VendorKind;
  name: string;
  contact_name: string | null;
  phone: string | null;
  email: string | null;
  website: string | null;
  notes: string | null;
  active: boolean;
  created_at: Date;
  updated_at: Date;
}

const toVendor = (r: VendorRow): Vendor => ({
  id: r.id,
  kind: r.kind,
  name: r.name,
  contactName: r.contact_name,
  phone: r.phone,
  email: r.email,
  website: r.website,
  notes: r.notes,
  active: r.active,
  createdAt: r.created_at.toISOString(),
  updatedAt: r.updated_at.toISOString(),
});

export async function listVendors(db: Queryable, q: { q?: string; includeInactive?: boolean }): Promise<Vendor[]> {
  const params: unknown[] = [];
  const filters: string[] = [];
  if (!q.includeInactive) filters.push('active');
  if (q.q) {
    params.push(`%${q.q.replace(/[\\%_]/g, '\\$&')}%`);
    filters.push(`(name ILIKE $1 OR contact_name ILIKE $1)`);
  }
  const { rows } = await db.query<VendorRow>(`SELECT * FROM vendors ${filters.length ? `WHERE ${filters.join(' AND ')}` : ''} ORDER BY active DESC, lower(name)`, params);
  return rows.map(toVendor);
}

export async function findVendor(db: Queryable, id: string, opts: { forUpdate?: boolean } = {}): Promise<Vendor | null> {
  const { rows } = await db.query<VendorRow>(`SELECT * FROM vendors WHERE id = $1 ${opts.forUpdate ? 'FOR UPDATE' : ''}`, [id]);
  return rows[0] ? toVendor(rows[0]) : null;
}

export const VENDOR_COLUMNS = { kind: 'kind', name: 'name', contactName: 'contact_name', phone: 'phone', email: 'email', website: 'website', notes: 'notes', active: 'active' } as const;
export type VendorField = keyof typeof VENDOR_COLUMNS;

export async function insertVendor(db: Queryable, v: Partial<Record<VendorField, unknown>>, createdBy: string): Promise<string> {
  const keys = (Object.keys(v) as VendorField[]).filter((k) => v[k] !== undefined);
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO vendors (${[...keys.map((k) => VENDOR_COLUMNS[k]), 'created_by'].join(', ')}) VALUES (${[...keys, 'x'].map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`,
    [...keys.map((k) => v[k]), createdBy],
  );
  return rows[0]!.id;
}

export async function updateVendor(db: Queryable, id: string, fields: Partial<Record<VendorField, unknown>>): Promise<void> {
  const keys = Object.keys(fields) as VendorField[];
  const sets = keys.map((k, i) => `${VENDOR_COLUMNS[k]} = $${i + 2}`);
  await db.query(`UPDATE vendors SET ${[...sets, 'updated_at = now()'].join(', ')} WHERE id = $1`, [id, ...keys.map((k) => fields[k])]);
}

interface MaterialRow {
  id: string;
  scope_item_id: string | null;
  vendor_id: string | null;
  vendor_name: string | null;
  description: string;
  quantity: string;
  unit: string;
  status: MaterialStatus;
  po_number: string | null;
  ordered_on: string | null;
  expected_on: string | null;
  received_on: string | null;
  expected_cost_cents: string | null;
  notes: string | null;
  updated_at: Date;
}

const SELECT_MATERIAL = `
  SELECT m.id, m.scope_item_id, m.vendor_id, v.name AS vendor_name, m.description, m.quantity::text, m.unit, m.status, m.po_number,
         ${day('m.ordered_on')} AS ordered_on, ${day('m.expected_on')} AS expected_on, ${day('m.received_on')} AS received_on,
         m.expected_cost_cents, m.notes, m.updated_at
    FROM project_materials m LEFT JOIN vendors v ON v.id = m.vendor_id`;

const toMaterial = (r: MaterialRow): Material => ({
  id: r.id,
  scopeItemId: r.scope_item_id,
  vendor: r.vendor_id ? { id: r.vendor_id, name: r.vendor_name ?? '' } : null,
  description: r.description,
  quantity: qty(r.quantity),
  unit: r.unit,
  status: r.status,
  poNumber: r.po_number,
  orderedOn: r.ordered_on,
  expectedOn: r.expected_on,
  receivedOn: r.received_on,
  expectedCostCents: r.expected_cost_cents === null ? null : Number(r.expected_cost_cents),
  notes: r.notes,
  updatedAt: r.updated_at.toISOString(),
});

export async function listMaterials(db: Queryable, projectId: string): Promise<Material[]> {
  const { rows } = await db.query<MaterialRow>(
    `${SELECT_MATERIAL} WHERE m.project_id = $1
      ORDER BY array_position(ARRAY['to_order', 'ordered', 'received', 'installed', 'cancelled'], m.status), m.expected_on NULLS LAST, m.created_at`,
    [projectId],
  );
  return rows.map(toMaterial);
}

export async function findMaterial(db: Queryable, projectId: string, id: string): Promise<Material | null> {
  await db.query('SELECT 1 FROM project_materials WHERE id = $1 FOR UPDATE', [id]);
  const { rows } = await db.query<MaterialRow>(`${SELECT_MATERIAL} WHERE m.project_id = $1 AND m.id = $2`, [projectId, id]);
  return rows[0] ? toMaterial(rows[0]) : null;
}

export const MATERIAL_COLUMNS = {
  scopeItemId: 'scope_item_id',
  vendorId: 'vendor_id',
  description: 'description',
  quantity: 'quantity',
  unit: 'unit',
  status: 'status',
  poNumber: 'po_number',
  orderedOn: 'ordered_on',
  expectedOn: 'expected_on',
  receivedOn: 'received_on',
  expectedCostCents: 'expected_cost_cents',
  notes: 'notes',
} as const;
export type MaterialField = keyof typeof MATERIAL_COLUMNS;

export async function insertMaterial(db: Queryable, projectId: string, m: Partial<Record<MaterialField, unknown>>, createdBy: string): Promise<string> {
  const keys = (Object.keys(m) as MaterialField[]).filter((k) => m[k] !== undefined);
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO project_materials (project_id, created_by${keys.map((k) => `, ${MATERIAL_COLUMNS[k]}`).join('')})
     VALUES ($1, $2${keys.map((_, i) => `, $${i + 3}`).join('')}) RETURNING id`,
    [projectId, createdBy, ...keys.map((k) => m[k])],
  );
  return rows[0]!.id;
}

export async function updateMaterial(db: Queryable, id: string, fields: Partial<Record<MaterialField, unknown>>): Promise<void> {
  const keys = Object.keys(fields) as MaterialField[];
  const sets = keys.map((k, i) => `${MATERIAL_COLUMNS[k]} = $${i + 2}`);
  await db.query(`UPDATE project_materials SET ${[...sets, 'updated_at = now()'].join(', ')} WHERE id = $1`, [id, ...keys.map((k) => fields[k])]);
}

// ---------------------------------------------------------------------------
// Change orders
// ---------------------------------------------------------------------------

export interface ChangeOrderRow {
  id: string;
  project_id: string;
  number: number;
  status: ChangeOrderStatus;
  title: string;
  reason: string | null;
  schedule_impact_days: number;
  tax_rate_bp: number;
  billing: ChangeOrderBilling;
  subtotal_cents: string;
  tax_cents: string;
  total_cents: string;
  sent_at: Date | null;
  sent_by: string | null;
  sent_by_name: string | null;
  decided_at: Date | null;
  voided_at: Date | null;
  void_reason: string | null;
  created_by: string | null;
  created_by_name: string | null;
  created_at: Date;
  updated_at: Date;
}

const SELECT_CHANGE_ORDER = `
  SELECT co.*, sb.full_name AS sent_by_name, cb.full_name AS created_by_name
    FROM change_orders co LEFT JOIN users sb ON sb.id = co.sent_by LEFT JOIN users cb ON cb.id = co.created_by`;

export const toChangeOrderSummary = (r: ChangeOrderRow): ChangeOrderSummary => ({
  id: r.id,
  number: r.number,
  status: r.status,
  title: r.title,
  totalCents: Number(r.total_cents),
  scheduleImpactDays: r.schedule_impact_days,
  sentAt: iso(r.sent_at),
  decidedAt: iso(r.decided_at),
  updatedAt: r.updated_at.toISOString(),
});

export async function listChangeOrders(db: Queryable, projectId: string): Promise<ChangeOrderRow[]> {
  const { rows } = await db.query<ChangeOrderRow>(`${SELECT_CHANGE_ORDER} WHERE co.project_id = $1 ORDER BY co.number`, [projectId]);
  return rows;
}

export async function findChangeOrder(db: Queryable, projectId: string, number: number, opts: { forUpdate?: boolean } = {}): Promise<ChangeOrderRow | null> {
  if (opts.forUpdate) await db.query('SELECT 1 FROM change_orders WHERE project_id = $1 AND number = $2 FOR UPDATE', [projectId, number]);
  const { rows } = await db.query<ChangeOrderRow>(`${SELECT_CHANGE_ORDER} WHERE co.project_id = $1 AND co.number = $2`, [projectId, number]);
  return rows[0] ?? null;
}

export async function insertChangeOrder(db: Queryable, projectId: string, c: { title: string; taxRateBp: number; createdBy: string }): Promise<number> {
  const { rows } = await db.query<{ number: number }>(
    `INSERT INTO change_orders (project_id, number, title, tax_rate_bp, created_by)
     VALUES ($1, (SELECT coalesce(max(number), 0) + 1 FROM change_orders WHERE project_id = $1), $2, $3, $4) RETURNING number`,
    [projectId, c.title, c.taxRateBp, c.createdBy],
  );
  return rows[0]!.number;
}

export async function changeOrderLines(db: Queryable, changeOrderId: string): Promise<ChangeOrderLine[]> {
  const { rows } = await db.query<{ id: string; kind: LineKind; name: string; description: string | null; quantity: string; unit: string; unit_price_cents: string; taxable: boolean }>(
    'SELECT id, kind, name, description, quantity::text, unit, unit_price_cents, taxable FROM change_order_lines WHERE change_order_id = $1 ORDER BY position',
    [changeOrderId],
  );
  return rows.map((r) => ({ key: r.id, kind: r.kind, name: r.name, description: r.description ?? '', quantity: qty(r.quantity), unit: r.unit, unitPriceCents: Number(r.unit_price_cents), taxable: r.taxable }));
}

export async function saveChangeOrderDraft(
  db: Queryable,
  id: string,
  d: {
    title: string;
    reason: string | null;
    scheduleImpactDays: number;
    taxRateBp: number;
    billing: ChangeOrderBilling;
    lines: { kind: LineKind; name: string; description: string | null; quantity: string; unit: string; unitPriceCents: number; taxable: boolean }[];
    subtotalCents: number;
    taxCents: number;
    totalCents: number;
  },
): Promise<void> {
  await db.query(
    `UPDATE change_orders SET title = $2, reason = $3, schedule_impact_days = $4, tax_rate_bp = $5, billing = $6,
            subtotal_cents = $7, tax_cents = $8, total_cents = $9, updated_at = now()
      WHERE id = $1`,
    [id, d.title, d.reason, d.scheduleImpactDays, d.taxRateBp, d.billing, d.subtotalCents, d.taxCents, d.totalCents],
  );
  await db.query('DELETE FROM change_order_lines WHERE change_order_id = $1', [id]);
  for (const [i, l] of d.lines.entries()) {
    await db.query(
      `INSERT INTO change_order_lines (change_order_id, position, kind, name, description, quantity, unit, unit_price_cents, taxable)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [id, i, l.kind, l.name, l.description, l.quantity, l.unit, l.unitPriceCents, l.taxable],
    );
  }
}

export async function setChangeOrderStatus(
  db: Queryable,
  id: string,
  status: ChangeOrderStatus,
  extra: { sentBy?: string; voidedBy?: string; voidReason?: string; decidedAt?: string } = {},
): Promise<void> {
  if (status === 'sent') await db.query(`UPDATE change_orders SET status = 'sent', sent_at = now(), sent_by = $2, updated_at = now() WHERE id = $1`, [id, extra.sentBy]);
  else if (status === 'void') await db.query(`UPDATE change_orders SET status = 'void', voided_at = now(), voided_by = $2, void_reason = $3, updated_at = now() WHERE id = $1`, [id, extra.voidedBy, extra.voidReason]);
  else await db.query(`UPDATE change_orders SET status = $2, decided_at = $3, updated_at = now() WHERE id = $1`, [id, status, extra.decidedAt]);
}

export async function insertApproval(
  db: Queryable,
  a: { changeOrderId: string; decision: 'approved' | 'rejected'; signerName: string | null; method: ApprovalMethod | null; decidedAt: string; reason: string | null; note: string | null; recordedBy: string },
): Promise<void> {
  await db.query(
    `INSERT INTO change_order_approvals (change_order_id, decision, signer_name, method, decided_at, reason, note, recorded_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [a.changeOrderId, a.decision, a.signerName, a.method, a.decidedAt, a.reason, a.note, a.recordedBy],
  );
}

export async function findApproval(db: Queryable, changeOrderId: string): Promise<ChangeOrderApproval | null> {
  const { rows } = await db.query<{
    decision: 'approved' | 'rejected';
    signer_name: string | null;
    method: ApprovalMethod | null;
    decided_at: Date;
    reason: string | null;
    note: string | null;
    recorded_by: string;
    recorded_by_name: string;
    recorded_at: Date;
  }>(
    `SELECT a.decision, a.signer_name, a.method, a.decided_at, a.reason, a.note, a.recorded_by, u.full_name AS recorded_by_name, a.recorded_at
       FROM change_order_approvals a JOIN users u ON u.id = a.recorded_by WHERE a.change_order_id = $1`,
    [changeOrderId],
  );
  const r = rows[0];
  if (!r) return null;
  return {
    decision: r.decision,
    signerName: r.signer_name,
    method: r.method,
    decidedAt: r.decided_at.toISOString(),
    reason: r.reason,
    note: r.note,
    recordedBy: { id: r.recorded_by, fullName: r.recorded_by_name },
    recordedAt: r.recorded_at.toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Billing schedule, payments, budgets and costs
// ---------------------------------------------------------------------------

export interface PaymentItemRow {
  id: string;
  position: number;
  kind: PaymentItemKind;
  label: string;
  due_text: string | null;
  amount_cents: string;
  source: 'estimate' | 'change_order';
  change_order_id: string | null;
  co_number: number | null;
  co_billing: ChangeOrderBilling | null;
  milestone_id: string | null;
  milestone_completed: boolean | null;
  due_on: string | null;
}

export async function listPaymentItems(db: Queryable, projectId: string): Promise<PaymentItemRow[]> {
  const { rows } = await db.query<PaymentItemRow>(
    `SELECT i.id, i.position, i.kind, i.label, i.due_text, i.amount_cents, i.source, i.change_order_id, co.number AS co_number, co.billing AS co_billing,
            i.milestone_id, CASE WHEN i.milestone_id IS NULL THEN NULL ELSE m.completed_at IS NOT NULL END AS milestone_completed,
            ${day('i.due_on')} AS due_on
       FROM project_payment_items i
       LEFT JOIN change_orders co ON co.id = i.change_order_id
       LEFT JOIN project_milestones m ON m.id = i.milestone_id
      WHERE i.project_id = $1 ORDER BY i.position`,
    [projectId],
  );
  return rows;
}

export async function insertPaymentItem(
  db: Queryable,
  projectId: string,
  i: { kind: PaymentItemKind; label: string; dueText: string | null; amountCents: number; source: 'estimate' | 'change_order'; changeOrderId: string | null },
): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO project_payment_items (project_id, position, kind, label, due_text, amount_cents, source, change_order_id)
     VALUES ($1, (SELECT coalesce(max(position) + 1, 0) FROM project_payment_items WHERE project_id = $1), $2, $3, $4, $5, $6, $7) RETURNING id`,
    [projectId, i.kind, i.label, i.dueText, i.amountCents, i.source, i.changeOrderId],
  );
  return rows[0]!.id;
}

export async function updatePaymentItem(db: Queryable, id: string, f: { dueOn?: string | null; milestoneId?: string | null }): Promise<void> {
  const sets: string[] = [];
  const params: unknown[] = [id];
  if (f.dueOn !== undefined) {
    params.push(f.dueOn);
    sets.push(`due_on = $${params.length}`);
  }
  if (f.milestoneId !== undefined) {
    params.push(f.milestoneId);
    sets.push(`milestone_id = $${params.length}`);
  }
  await db.query(`UPDATE project_payment_items SET ${sets.join(', ')} WHERE id = $1`, params);
}

interface MoneyRow {
  id: string;
  recorded_by: string;
  recorded_by_name: string;
  recorded_at: Date;
  voided_at: Date | null;
  voided_by: string | null;
  voided_by_name: string | null;
  void_reason: string | null;
  amount_cents: string;
}

export async function listPayments(db: Queryable, projectId: string): Promise<Payment[]> {
  const { rows } = await db.query<MoneyRow & { payment_item_id: string | null; received_on: string; method: PaymentMethod; reference: string | null; note: string | null; receipt_number: number | null; allocated: string }>(
    `SELECT pay.id, pay.payment_item_id, ${day('pay.received_on')} AS received_on, pay.amount_cents, pay.method, pay.reference, pay.note,
            pay.recorded_by, rb.full_name AS recorded_by_name, pay.recorded_at, pay.voided_at, pay.voided_by, vb.full_name AS voided_by_name, pay.void_reason,
            rc.number AS receipt_number,
            coalesce((SELECT sum(a.amount_cents) FROM payment_allocations a WHERE a.payment_id = pay.id AND a.voided_at IS NULL), 0) AS allocated
       FROM project_payments pay JOIN users rb ON rb.id = pay.recorded_by LEFT JOIN users vb ON vb.id = pay.voided_by
       LEFT JOIN payment_receipts rc ON rc.payment_id = pay.id
      WHERE pay.project_id = $1 ORDER BY pay.received_on, pay.recorded_at`,
    [projectId],
  );
  return rows.map((r) => ({
    id: r.id,
    receiptNumber: r.receipt_number,
    allocatedCents: Number(r.allocated),
    paymentItemId: r.payment_item_id,
    receivedOn: r.received_on,
    amountCents: Number(r.amount_cents),
    method: r.method,
    reference: r.reference,
    note: r.note,
    recordedBy: { id: r.recorded_by, fullName: r.recorded_by_name },
    recordedAt: r.recorded_at.toISOString(),
    voidedAt: iso(r.voided_at),
    voidedBy: person(r.voided_by, r.voided_by_name),
    voidReason: r.void_reason,
  }));
}

export async function insertPayment(
  db: Queryable,
  projectId: string,
  p: { paymentItemId: string | null; receivedOn: string; amountCents: number; method: PaymentMethod; reference: string | null; note: string | null; recordedBy: string },
): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO project_payments (project_id, payment_item_id, received_on, amount_cents, method, reference, note, recorded_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
    [projectId, p.paymentItemId, p.receivedOn, p.amountCents, p.method, p.reference, p.note, p.recordedBy],
  );
  return rows[0]!.id;
}

/** Voids a payment or cost once; returns the row, or null when not found. */
export async function voidMoneyRow(db: Queryable, table: 'project_payments' | 'project_costs', projectId: string, id: string, by: string, reason: string) {
  const { rows } = await db.query<{ amount_cents: string; voided_at: Date | null }>(`SELECT amount_cents, voided_at FROM ${table} WHERE project_id = $1 AND id = $2 FOR UPDATE`, [projectId, id]);
  const row = rows[0];
  if (!row || row.voided_at) return row ? { amountCents: Number(row.amount_cents), alreadyVoid: true } : null;
  await db.query(`UPDATE ${table} SET voided_at = now(), voided_by = $2, void_reason = $3 WHERE id = $1`, [id, by, reason]);
  return { amountCents: Number(row.amount_cents), alreadyVoid: false };
}

export async function listBudgets(db: Queryable, projectId: string): Promise<{ category: CostCategory; budgetCents: number }[]> {
  const { rows } = await db.query<{ category: CostCategory; budget_cents: string }>(
    `SELECT category, budget_cents FROM project_budgets WHERE project_id = $1
      ORDER BY array_position(ARRAY['materials', 'labor', 'subcontractor', 'equipment', 'permits', 'other'], category)`,
    [projectId],
  );
  return rows.map((r) => ({ category: r.category, budgetCents: Number(r.budget_cents) }));
}

export async function setBudget(db: Queryable, projectId: string, category: CostCategory, budgetCents: number | null, by: string): Promise<void> {
  if (budgetCents === null) await db.query('DELETE FROM project_budgets WHERE project_id = $1 AND category = $2', [projectId, category]);
  else {
    await db.query(
      `INSERT INTO project_budgets (project_id, category, budget_cents, updated_by) VALUES ($1, $2, $3, $4)
       ON CONFLICT (project_id, category) DO UPDATE SET budget_cents = EXCLUDED.budget_cents, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [projectId, category, budgetCents, by],
    );
  }
}

export async function listCosts(db: Queryable, projectId: string): Promise<Cost[]> {
  const { rows } = await db.query<
    MoneyRow & { category: CostCategory; incurred_on: string; vendor_id: string | null; vendor_name: string | null; material_id: string | null; description: string; reference: string | null }
  >(
    `SELECT c.id, c.category, ${day('c.incurred_on')} AS incurred_on, c.vendor_id, v.name AS vendor_name, c.material_id, c.description, c.reference, c.amount_cents,
            c.recorded_by, rb.full_name AS recorded_by_name, c.recorded_at, c.voided_at, c.voided_by, vb.full_name AS voided_by_name, c.void_reason
       FROM project_costs c JOIN users rb ON rb.id = c.recorded_by LEFT JOIN users vb ON vb.id = c.voided_by LEFT JOIN vendors v ON v.id = c.vendor_id
      WHERE c.project_id = $1 ORDER BY c.incurred_on, c.recorded_at`,
    [projectId],
  );
  return rows.map((r) => ({
    id: r.id,
    category: r.category,
    incurredOn: r.incurred_on,
    vendor: r.vendor_id ? { id: r.vendor_id, name: r.vendor_name ?? '' } : null,
    materialId: r.material_id,
    description: r.description,
    reference: r.reference,
    amountCents: Number(r.amount_cents),
    recordedBy: { id: r.recorded_by, fullName: r.recorded_by_name },
    recordedAt: r.recorded_at.toISOString(),
    voidedAt: iso(r.voided_at),
    voidedBy: person(r.voided_by, r.voided_by_name),
    voidReason: r.void_reason,
  }));
}

export async function insertCost(
  db: Queryable,
  projectId: string,
  c: { category: CostCategory; incurredOn: string; vendorId: string | null; materialId: string | null; description: string; reference: string | null; amountCents: number; recordedBy: string },
): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO project_costs (project_id, category, incurred_on, vendor_id, material_id, description, reference, amount_cents, recorded_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
    [projectId, c.category, c.incurredOn, c.vendorId, c.materialId, c.description, c.reference, c.amountCents, c.recordedBy],
  );
  return rows[0]!.id;
}

// ---------------------------------------------------------------------------
// Progress updates and the trail
// ---------------------------------------------------------------------------

export async function listUpdates(db: Queryable, projectId: string): Promise<ProjectUpdate[]> {
  const { rows } = await db.query<{
    id: string;
    kind: UpdateKind;
    body: string;
    author_user_id: string | null;
    author_name: string | null;
    occurred_at: Date;
    refs: { id: string; kind: ReferenceKind; title: string; url: string; added_by: string | null; added_by_name: string | null; created_at: string }[];
  }>(
    `SELECT u.id, u.kind, u.body, u.author_user_id, a.full_name AS author_name, u.occurred_at,
            coalesce((SELECT json_agg(json_build_object('id', r.id, 'kind', r.kind, 'title', r.title, 'url', r.url, 'added_by', r.added_by,
                                                        'added_by_name', ab.full_name, 'created_at', r.created_at) ORDER BY r.created_at, r.id)
                        FROM project_references r LEFT JOIN users ab ON ab.id = r.added_by WHERE r.update_id = u.id), '[]') AS refs
       FROM project_updates u LEFT JOIN users a ON a.id = u.author_user_id
      WHERE u.project_id = $1 ORDER BY u.occurred_at DESC, u.created_at DESC`,
    [projectId],
  );
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    body: r.body,
    author: person(r.author_user_id, r.author_name),
    occurredAt: r.occurred_at.toISOString(),
    references: r.refs.map(
      (x): ProjectReference => ({ id: x.id, kind: x.kind, title: x.title, url: x.url, addedBy: person(x.added_by, x.added_by_name), createdAt: new Date(x.created_at).toISOString() }),
    ),
  }));
}

export async function insertUpdate(
  db: Queryable,
  projectId: string,
  u: { kind: UpdateKind; body: string; occurredAt: string | null; authorId: string; references: { kind: ReferenceKind; title: string; url: string }[] },
): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO project_updates (project_id, kind, body, author_user_id, occurred_at) VALUES ($1, $2, $3, $4, coalesce($5::timestamptz, now())) RETURNING id`,
    [projectId, u.kind, u.body, u.authorId, u.occurredAt],
  );
  const id = rows[0]!.id;
  for (const r of u.references) {
    await db.query('INSERT INTO project_references (project_id, update_id, kind, title, url, added_by) VALUES ($1, $2, $3, $4, $5, $6)', [projectId, id, r.kind, r.title, r.url, u.authorId]);
  }
  return id;
}

export async function insertProjectEvent(
  db: Queryable,
  e: { projectId: string; kind: ProjectEventKind; actorId: string | null; meta?: RequestMeta; details?: Record<string, unknown> },
): Promise<void> {
  await db.query(
    `INSERT INTO project_events (project_id, kind, actor_user_id, ip, user_agent, details) VALUES ($1, $2, $3, $4::inet, $5, $6)`,
    [e.projectId, e.kind, e.actorId, cleanIp(e.meta?.ip), e.meta?.userAgent?.slice(0, 300) ?? null, JSON.stringify(e.details ?? {})],
  );
}

export async function listProjectEvents(db: Queryable, projectId: string): Promise<ProjectEvent[]> {
  const { rows } = await db.query<{ id: string; kind: ProjectEventKind; occurred_at: Date; actor_user_id: string | null; actor_name: string | null; details: Record<string, unknown> }>(
    `SELECT e.id::text, e.kind, e.occurred_at, e.actor_user_id, u.full_name AS actor_name, e.details
       FROM project_events e LEFT JOIN users u ON u.id = e.actor_user_id
      WHERE e.project_id = $1 ORDER BY e.id DESC LIMIT 500`,
    [projectId],
  );
  return rows.map((r) => ({ id: r.id, kind: r.kind, occurredAt: r.occurred_at.toISOString(), actor: person(r.actor_user_id, r.actor_name), details: r.details }));
}

export async function propertyFor(db: Queryable, id: string | null): Promise<{ id: string; address: string } | null> {
  if (!id) return null;
  const { rows } = await db.query<PropertyRow>('SELECT * FROM properties WHERE id = $1', [id]);
  return rows[0] ? { id: rows[0].id, address: propertyAddress(rows[0]) } : null;
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

export async function reportRows(db: Queryable, status: 'active' | 'completed' | 'all') {
  const filter = status === 'all' ? `p.status <> 'cancelled'` : STATUS_FILTER[status]!;
  const { rows } = await db.query<{
    id: string;
    number: number;
    title: string;
    status: ProjectStatus;
    customer_id: string;
    customer_number: number;
    customer_name: string;
    contract: string;
    revenue: string;
    approved_total: string;
    approved_subtotal: string;
    cost: string;
    paid: string;
  }>(
    `SELECT p.id, p.number, p.title, p.status, c.id AS customer_id, c.number AS customer_number, c.name AS customer_name,
            p.original_contract_cents AS contract, p.original_revenue_cents AS revenue,
            coalesce((SELECT sum(total_cents) FROM change_orders WHERE project_id = p.id AND status = 'approved'), 0) AS approved_total,
            coalesce((SELECT sum(subtotal_cents) FROM change_orders WHERE project_id = p.id AND status = 'approved'), 0) AS approved_subtotal,
            coalesce((SELECT sum(amount_cents) FROM project_costs WHERE project_id = p.id AND voided_at IS NULL), 0) AS cost,
            coalesce((SELECT sum(amount_cents) FROM project_payments WHERE project_id = p.id AND voided_at IS NULL), 0) AS paid
       FROM projects p JOIN customers c ON c.id = p.customer_id
      WHERE ${filter}
      ORDER BY p.number DESC`,
  );
  return rows;
}
