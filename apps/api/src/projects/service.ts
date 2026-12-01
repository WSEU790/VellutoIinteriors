/**
 * Projects and operations (docs/PROJECTS.md): accepted estimates become
 * projects; the original contract stays frozen and every change goes
 * through a change order. The API enforces who sees and does what:
 * field crew see only their projects, and never prices or money.
 */
import type pg from 'pg';
import {
  CHANGE_ORDER_BILLING_LABELS,
  COST_CATEGORY_LABELS,
  DEFAULT_MILESTONES,
  FIELD_TASK_STATUSES,
  TASK_STATUS_LABELS,
  PROJECT_STATUS_LABELS,
  ROLES,
  calculateChangeOrder,
  changeOrderNumber,
  changeOrderProblems,
  completionProblems,
  estimateNumber,
  formatUsd,
  hasPermission,
  invoiceNumber,
  receiptNumber,
  lineAmountCents,
  profitability,
  projectMoves,
  projectNumber,
  reconcileProject,
  type AssignablePerson,
  type ChangeOrderContent,
  type ChangeOrderDetail,
  type CostCategory,
  type MemberRole,
  type Permission,
  type ProjectAccess,
  type ProjectDetail,
  type ProjectDetailResponse,
  type ProjectListResponse,
  type ProjectReport,
  type ProjectStatus,
  type Role,
  type Vendor,
} from '@velluto/shared';
import { queryAll, withTransaction, type Queryable } from '../db/transaction.js';
import { recordAudit } from '../identity/audit.js';
import type { AuthContext, RequestMeta } from '../identity/service.js';
import { findProperty } from '../customers/store.js';
import { getSettings } from '../estimates/store.js';
import { HttpError } from '../middleware/errors.js';
import { findOpportunity, insertOpportunityActivity } from '../pipeline/store.js';
import { renderChangeOrderPdf } from './pdf.js';
import { applyCredit } from '../invoices/allocate.js';
import { findInvoice, insertInvoiceEvent, insertReceipt, invoiceLines, invoiceNumbersByItem, invoicedByItem, projectInvoices, takeNumber, toInvoiceListItem, voidAllocations } from '../invoices/store.js';
import type {
  ApproveInput,
  BudgetInput,
  ChangeOrderDraftInput,
  CompleteInput,
  CostInput,
  MaterialCreateInput,
  MaterialUpdateInput,
  MemberInput,
  MilestoneUpdateInput,
  PaymentInput,
  PaymentItemUpdateInput,
  ProjectCreateInput,
  ProjectListQuery,
  ProjectUpdateInput,
  RejectInput,
  ScheduleCreateInput,
  ScheduleUpdateInput,
  TaskCreateInput,
  TaskReviewInput,
  TaskUpdateInput,
  UpdateInput,
  VendorCreateInput,
  VendorUpdateInput,
} from './schemas.js';
import {
  acceptedLines,
  activeUsers,
  appendScope,
  changeOrderLines,
  deleteMember,
  findAcceptanceFor,
  findApproval,
  findChangeOrder,
  findMaterial,
  findMilestone,
  findProject,
  findTask,
  findUser,
  findVendor,
  insertApproval,
  insertChangeOrder,
  insertCost,
  insertMaterial,
  insertMember,
  insertMilestone,
  insertPayment,
  insertPaymentItem,
  insertProject,
  insertProjectEvent,
  insertScheduleEntry,
  insertTask,
  insertUpdate,
  insertVendor,
  isMember,
  listBudgets,
  listChangeOrders,
  listCosts,
  listMaterials,
  listMembers,
  listMilestones,
  listPaymentItems,
  listPayments,
  listProjectEvents,
  listProjects,
  listSchedule,
  listScope,
  listTasks,
  listUpdates,
  listVendors,
  memberCommitments,
  openWork,
  projectsForEstimate,
  propertyFor,
  reportRows,
  saveChangeOrderDraft,
  scheduleConflicts,
  scheduleEntryRow,
  setBudget,
  setChangeOrderStatus,
  setCrew,
  setMemberRole,
  toChangeOrderSummary,
  touchProject,
  updateMaterial,
  updateMilestone,
  updatePaymentItem,
  updateProject,
  updateScheduleEntry,
  updateTask,
  updateVendor,
  voidMoneyRow,
  type ChangeOrderRow,
  type MaterialField,
  type ProjectField,
  type ProjectRow,
  type TaskField,
  type VendorField,
} from './store.js';

type Db = pg.PoolClient;
const REVIEW = 'Please review the highlighted fields.';
const invalid = (fieldErrors: Record<string, string>) => new HttpError(422, REVIEW, fieldErrors);
const notFound = () => new HttpError(404, 'Project not found.');
const actorOf = (auth: AuthContext) => ({ id: auth.user.id, email: auth.user.email });
const can = (auth: AuthContext, p: Permission) => hasPermission(auth.user.role, p);
const pgCode = (err: unknown) => (typeof err === 'object' && err !== null ? (err as { code?: unknown; constraint?: unknown }) : {});
const CLOSED: readonly ProjectStatus[] = ['completed', 'cancelled'];

/** What a person may see and do on projects in general. */
function accessOf(auth: AuthContext): ProjectAccess {
  const read = can(auth, 'projects:read');
  return {
    write: can(auth, 'projects:write'),
    money: read,
    financials: can(auth, 'projects:financials'),
    payments: can(auth, 'payments:write'),
    manage: can(auth, 'projects:manage'),
    fieldOnly: !read && can(auth, 'projects:field'),
  };
}

const fmtDate = (iso: string, timeZone: string) =>
  new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone }).format(new Date(iso));

export class ProjectService {
  constructor(
    private readonly pool: pg.Pool,
    private readonly options: { timeZone: string },
  ) {}

  private async today(db: Queryable): Promise<string> {
    const { rows } = await db.query<{ d: string }>(`SELECT to_char((now() AT TIME ZONE $1)::date, 'YYYY-MM-DD') AS d`, [this.options.timeZone]);
    return rows[0]!.d;
  }

  private async event(db: Db, project: { id: string }, kind: Parameters<typeof insertProjectEvent>[1]['kind'], auth: AuthContext, meta: RequestMeta, details: Record<string, unknown> = {}) {
    await insertProjectEvent(db, { projectId: project.id, kind, actorId: auth.user.id, meta, details });
  }

  private async audit(db: Db, auth: AuthContext, meta: RequestMeta, action: string, project: ProjectRow, details: Record<string, unknown> = {}) {
    await recordAudit(db, { action, actor: actorOf(auth), ...meta, details: { projectId: project.id, project: projectNumber(project.number), ...details } });
  }

  /** Locks the project and checks the person may see it at all (field crew: members only). */
  private async lock(db: Db, auth: AuthContext, id: string): Promise<ProjectRow> {
    const row = await findProject(db, id, { forUpdate: true });
    if (!row) throw notFound();
    if (accessOf(auth).fieldOnly && !(await isMember(db, id, auth.user.id))) throw notFound();
    return row;
  }

  /** Refuses changes to the work of a completed or cancelled project. */
  private assertOpen(row: ProjectRow) {
    if (row.status === 'completed') throw new HttpError(409, `${projectNumber(row.number)} is completed. An owner or administrator can reopen it to make changes.`);
    if (row.status === 'cancelled') throw new HttpError(409, `${projectNumber(row.number)} was cancelled. An owner or administrator can reopen it to make changes.`);
  }

  private requireWrite(auth: AuthContext) {
    if (!can(auth, 'projects:write')) throw new HttpError(403, "You don't have permission to do that.");
  }

  /** An active person who can be put on the project. */
  private async activePerson(db: Queryable, id: string, field: string) {
    const user = await findUser(db, id);
    if (!user || user.status !== 'active') throw invalid({ [field]: 'Choose an active team member.' });
    return user;
  }

  /** Adds someone as a member when work is assigned to them. */
  private async ensureMember(db: Db, project: ProjectRow, user: { id: string; fullName: string; role: Role }, auth: AuthContext, meta: RequestMeta) {
    const role: MemberRole = user.role === 'field' ? 'installer' : 'other';
    if (await insertMember(db, project.id, user.id, role, auth.user.id)) {
      await this.event(db, project, 'member_added', auth, meta, { userId: user.id, name: user.fullName, role, automatic: true });
    }
  }

  // ---------------------------------------------------------------------------
  // Reading
  // ---------------------------------------------------------------------------

  list(auth: AuthContext, q: ProjectListQuery): Promise<ProjectListResponse> {
    return listProjects(this.pool, q, { userId: auth.user.id, fieldOnly: accessOf(auth).fieldOnly });
  }

  /** Everyone who can be put on a project (active staff), with their role. */
  async people(): Promise<AssignablePerson[]> {
    return activeUsers(this.pool, [...ROLES]);
  }

  async get(auth: AuthContext, id: string): Promise<ProjectDetailResponse> {
    const row = await findProject(this.pool, id);
    if (!row) throw notFound();
    const access = accessOf(auth);
    if (access.fieldOnly && !(await isMember(this.pool, id, auth.user.id))) throw notFound();
    return this.detailOf(this.pool, row, access);
  }

  private async detailOf(db: Queryable, row: ProjectRow, access: ProjectAccess): Promise<ProjectDetailResponse> {
    const id = row.id;
    const [members, scope, milestones, tasks, schedule, materials, updates, work, changeOrders, property, today] = await queryAll(db, [
      () => listMembers(db, id),
      () => listScope(db, id),
      () => listMilestones(db, id),
      () => listTasks(db, id),
      () => listSchedule(db, id),
      () => listMaterials(db, id),
      () => listUpdates(db, id),
      () => openWork(db, id),
      () => listChangeOrders(db, id),
      () => propertyFor(db, row.property_id),
      () => this.today(db),
    ]);
    const project: ProjectDetail = {
      id,
      number: row.number,
      title: row.title,
      status: row.status,
      notes: row.notes,
      startOn: row.start_on,
      targetCompletionOn: row.target_completion_on,
      customer: { id: row.customer_id, number: row.customer_number, name: row.customer_name, email: row.customer_email, phone: row.customer_phone },
      property,
      opportunity: { id: row.opportunity_id, title: row.opportunity_title },
      estimate: { id: row.estimate_id, number: row.estimate_number, version: row.estimate_version, acceptedAt: row.accepted_at.toISOString(), signerName: row.signer_name },
      projectManager: row.project_manager_user_id ? { id: row.project_manager_user_id, fullName: row.project_manager_name ?? '' } : null,
      duplicate: row.duplicate_reason ? { reason: row.duplicate_reason, authorizedBy: { id: row.duplicate_authorized_by!, fullName: row.duplicate_authorized_by_name ?? '' } } : null,
      completion: row.completed_at
        ? { completedAt: row.completed_at.toISOString(), signedBy: row.completion_signed_by!, signedOn: row.completion_signed_on!, note: row.completion_note }
        : null,
      cancelledAt: row.cancelled_at?.toISOString() ?? null,
      cancelReason: row.cancelled_at ? row.cancel_reason : null,
      createdBy: row.created_by ? { id: row.created_by, fullName: row.created_by_name ?? '' } : null,
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
    };
    const base = {
      project,
      access,
      members,
      milestones,
      tasks,
      schedule,
      updates,
      completionProblems: completionProblems({ openTasks: work.tasks, openPunchItems: work.punch, submittedPunchItems: work.submitted, pendingChangeOrders: work.pendingChangeOrders }),
    };
    if (access.fieldOnly) {
      return {
        ...base,
        scope: scope.map((s) => ({ ...s, unitPriceCents: null, amountCents: null })),
        materials: materials.map((m) => ({ ...m, expectedCostCents: null })),
        changeOrders: [],
        acceptedTotals: null,
        reconciliation: null,
        paymentItems: null,
        payments: null,
        invoices: null,
        budgets: null,
        costs: null,
        profitability: null,
        events: null,
      };
    }

    const [itemRows, payments, events, invoiced, invoiceNumbers, invoiceRows] = await queryAll(db, [
      () => listPaymentItems(db, id),
      () => listPayments(db, id),
      () => listProjectEvents(db, id),
      () => invoicedByItem(db, id),
      () => invoiceNumbersByItem(db, id),
      () => projectInvoices(db, id),
    ]);
    const approved = changeOrders.filter((c) => c.status === 'approved');
    const reconciliation = reconcileProject({
      originalContractCents: Number(row.original_contract_cents),
      approvedChangeOrderTotals: approved.map((c) => Number(c.total_cents)),
      items: itemRows.map((i) => ({
        id: i.id,
        position: i.position,
        kind: i.kind,
        amountCents: Number(i.amount_cents),
        dueOn: i.due_on,
        milestoneCompleted: i.milestone_completed,
        billing: i.co_billing,
      })),
      payments: payments.filter((p) => !p.voidedAt).map((p) => ({ amountCents: p.amountCents, paymentItemId: p.paymentItemId })),
      today,
      projectCompleted: row.status === 'completed',
    });
    const states = new Map(reconciliation.items.map((s) => [s.id, s]));
    let financials: Pick<ProjectDetailResponse, 'budgets' | 'costs' | 'profitability'> = { budgets: null, costs: null, profitability: null };
    if (access.financials) {
      const [budgets, costs] = await queryAll(db, [() => listBudgets(db, id), () => listCosts(db, id)]);
      financials = {
        budgets,
        costs,
        profitability: profitability({
          originalRevenueCents: Number(row.original_revenue_cents),
          approvedChangeOrderSubtotals: approved.map((c) => Number(c.subtotal_cents)),
          costs: costs.filter((c) => !c.voidedAt),
          budgets,
        }),
      };
    }
    return {
      ...base,
      scope,
      materials,
      changeOrders: changeOrders.map(toChangeOrderSummary),
      acceptedTotals: {
        subtotalCents: Number(row.accepted_subtotal),
        discountCents: Number(row.accepted_discount),
        taxCents: Number(row.accepted_tax),
        totalCents: Number(row.accepted_total),
      },
      reconciliation,
      paymentItems: itemRows.map((i) => ({
        id: i.id,
        position: i.position,
        kind: i.kind,
        label: i.label,
        dueText: i.due_text,
        amountCents: Number(i.amount_cents),
        source: i.source,
        changeOrderNumber: i.co_number,
        milestoneId: i.milestone_id,
        dueOn: i.due_on,
        state: states.get(i.id)!,
        invoicedCents: invoiced[i.id] ?? 0,
        invoiceNumbers: invoiceNumbers[i.id] ?? [],
      })),
      payments,
      invoices: invoiceRows.map((r) => toInvoiceListItem(r, today)),
      ...financials,
      events,
    };
  }

  private async reload(auth: AuthContext, id: string): Promise<ProjectDetailResponse> {
    return this.get(auth, id);
  }

  // ---------------------------------------------------------------------------
  // Creating a project from an accepted estimate
  // ---------------------------------------------------------------------------

  async create(auth: AuthContext, input: ProjectCreateInput, meta: RequestMeta): Promise<ProjectDetailResponse> {
    this.requireWrite(auth);
    let id: string;
    try {
      id = await withTransaction(this.pool, async (db) => {
        const { rows: [est] } = await db.query<{ id: string; number: number; title: string; opportunity_id: string; customer_id: string; voided_at: Date | null }>(
          'SELECT id, number, title, opportunity_id, customer_id, voided_at FROM estimates WHERE id = $1 FOR UPDATE',
          [input.estimateId],
        );
        if (!est) throw invalid({ estimateId: 'Estimate not found.' });
        const { rows: [version] } = await db.query<{ id: string; version: number; property_id: string | null }>(
          `SELECT id, version, property_id FROM estimate_versions WHERE estimate_id = $1 AND status = 'accepted'`,
          [est.id],
        );
        if (!version) throw new HttpError(409, `${estimateNumber(est.number)} hasn't been accepted. Only an accepted estimate can become a project.`);
        const opp = (await findOpportunity(db, est.opportunity_id))!;
        if (opp.status === 'lost') throw new HttpError(409, 'This opportunity is marked lost. Reopen it before starting a project.');

        // One project per accepted estimate, unless explicitly authorized.
        const existing = await projectsForEstimate(db, est.id);
        if (existing.length && !input.authorizeDuplicate) {
          const names = existing.map((p) => projectNumber(p.number)).join(', ');
          const message = `${estimateNumber(est.number)} already became ${names}. Open that project, or record further work as a change order. An owner or administrator can authorize another project from this estimate, with a reason.`;
          throw new HttpError(409, message, { authorizeDuplicate: message });
        }
        if (input.authorizeDuplicate && !existing.length) throw invalid({ authorizeDuplicate: 'This estimate has no project yet, so no authorization is needed.' });
        if (input.authorizeDuplicate && !can(auth, 'projects:manage')) {
          throw new HttpError(403, 'Only an owner or administrator can authorize another project from the same estimate.');
        }

        let pmId: string | null = null;
        if (input.projectManagerUserId) {
          const pm = await this.activePerson(db, input.projectManagerUserId, 'projectManagerUserId');
          if (!hasPermission(pm.role, 'projects:write')) throw invalid({ projectManagerUserId: 'Choose someone who can manage projects.' });
          pmId = pm.id;
        }

        const acceptance = (await findAcceptanceFor(db, version.id))!;
        const title = input.title ?? opp.title;
        const created = await insertProject(db, {
          customerId: est.customer_id,
          opportunityId: est.opportunity_id,
          estimateId: est.id,
          estimateVersionId: version.id,
          propertyId: version.property_id,
          title,
          projectManagerUserId: pmId,
          startOn: input.startOn ?? null,
          targetCompletionOn: input.targetCompletionOn ?? null,
          originalContractCents: Number(acceptance.total_cents),
          originalTaxCents: Number(acceptance.tax_cents),
          duplicateReason: input.authorizeDuplicate?.reason ?? null,
          duplicateAuthorizedBy: input.authorizeDuplicate ? auth.user.id : null,
          createdBy: auth.user.id,
        });

        // The accepted scope, copied: included lines, chosen alternatives, selected upgrades.
        const lines = await acceptedLines(db, version.id, acceptance.selected_item_ids);
        const scopeIds = await appendScope(
          db,
          created.id,
          lines.map((l) => ({
            source: 'estimate',
            estimateItemId: l.id,
            changeOrderId: null,
            sectionTitle: l.section_title,
            sectionKind: l.section_kind,
            kind: l.kind,
            catalogItemId: l.catalog_item_id,
            name: l.name,
            description: l.description,
            quantity: l.quantity,
            unit: l.unit,
            unitPriceCents: Number(l.unit_price_cents),
            amountCents: lineAmountCents(l.quantity, Number(l.unit_price_cents)),
            taxable: l.taxable,
          })),
        );
        // Procurement starts from the material lines.
        for (const [i, l] of lines.entries()) {
          if (l.kind !== 'material') continue;
          await insertMaterial(db, created.id, { scopeItemId: scopeIds[i], description: l.name, quantity: l.quantity, unit: l.unit }, auth.user.id);
        }
        for (const title of DEFAULT_MILESTONES) await insertMilestone(db, created.id, { title, dueOn: null });
        // The billing schedule, exactly as accepted.
        const payments = acceptance.payments.length ? acceptance.payments : [{ kind: 'final' as const, label: 'Contract total', due: null, amountCents: Number(acceptance.total_cents) }];
        for (const p of payments) {
          await insertPaymentItem(db, created.id, { kind: p.kind, label: p.label, dueText: p.due, amountCents: p.amountCents, source: 'estimate', changeOrderId: null });
        }
        if (pmId) await insertMember(db, created.id, pmId, 'project_manager', auth.user.id);

        const details = {
          estimateId: est.id,
          estimateNumber: est.number,
          version: version.version,
          originalContractCents: Number(acceptance.total_cents),
          scopeItems: lines.length,
          ...(input.authorizeDuplicate ? { duplicateReason: input.authorizeDuplicate.reason, existingProjects: existing.map((p) => p.number) } : {}),
        };
        await insertProjectEvent(db, { projectId: created.id, kind: 'created', actorId: auth.user.id, meta, details });
        await insertOpportunityActivity(db, {
          opportunityId: est.opportunity_id,
          kind: 'project_created',
          authorId: auth.user.id,
          details: { projectId: created.id, number: created.number, title, estimateNumber: est.number, ...(input.authorizeDuplicate ? { duplicate: true } : {}) },
        });
        await recordAudit(db, {
          action: input.authorizeDuplicate ? 'project.created_duplicate' : 'project.created',
          actor: actorOf(auth),
          ...meta,
          details: { projectId: created.id, project: projectNumber(created.number), estimate: estimateNumber(est.number), ...details },
        });
        return created.id;
      });
    } catch (err) {
      if (pgCode(err).constraint === 'projects_one_per_estimate') throw new HttpError(409, 'This estimate already became a project.');
      throw err;
    }
    return this.reload(auth, id);
  }

  // ---------------------------------------------------------------------------
  // Details, status and completion
  // ---------------------------------------------------------------------------

  async update(auth: AuthContext, id: string, patch: ProjectUpdateInput, meta: RequestMeta): Promise<ProjectDetailResponse> {
    await withTransaction(this.pool, async (db) => {
      const row = await this.lock(db, auth, id);
      if (row.status === 'cancelled') this.assertOpen(row);
      const fields: Partial<Record<ProjectField, unknown>> = {};
      const changes: Record<string, { from: unknown; to: unknown }> = {};
      const current: Record<string, unknown> = {
        title: row.title,
        projectManagerUserId: row.project_manager_user_id,
        propertyId: row.property_id,
        startOn: row.start_on,
        targetCompletionOn: row.target_completion_on,
        notes: row.notes,
      };
      for (const [k, v] of Object.entries(patch)) {
        if (v === undefined || v === current[k]) continue;
        fields[k as ProjectField] = v;
        changes[k] = { from: current[k], to: v };
      }
      const start = (fields.startOn as string | null | undefined) !== undefined ? (fields.startOn as string | null) : row.start_on;
      const target = (fields.targetCompletionOn as string | null | undefined) !== undefined ? (fields.targetCompletionOn as string | null) : row.target_completion_on;
      if (start && target && target < start) throw invalid({ targetCompletionOn: 'The target completion date must be on or after the start date.' });
      if (fields.propertyId) {
        const property = await findProperty(db, fields.propertyId as string);
        if (!property || property.customer_id !== row.customer_id) throw invalid({ propertyId: "Choose one of this customer's properties." });
      }
      if (fields.projectManagerUserId) {
        const pm = await this.activePerson(db, fields.projectManagerUserId as string, 'projectManagerUserId');
        if (!hasPermission(pm.role, 'projects:write')) throw invalid({ projectManagerUserId: 'Choose someone who can manage projects.' });
        if (!(await insertMember(db, id, pm.id, 'project_manager', auth.user.id))) await setMemberRole(db, id, pm.id, 'project_manager');
      }
      if (!Object.keys(fields).length) return;
      await updateProject(db, id, fields);
      await this.event(db, row, 'updated', auth, meta, { changes });
      // Dates are commitments to the customer: changing the target date (including
      // overriding one moved by a change order) is also kept in the audit log.
      if (changes.targetCompletionOn) await this.audit(db, auth, meta, 'project.target_date_changed', row, changes.targetCompletionOn);
    });
    return this.reload(auth, id);
  }

  async setStatus(auth: AuthContext, id: string, status: ProjectStatus, meta: RequestMeta): Promise<ProjectDetailResponse> {
    await withTransaction(this.pool, async (db) => {
      const row = await this.lock(db, auth, id);
      if (row.status === status) return;
      if (status === 'completed') throw new HttpError(409, 'Use "Complete project", which checks the punch list and records the sign-off.');
      if (status === 'cancelled') throw new HttpError(409, 'Use "Cancel project", which needs a reason.');
      if (CLOSED.includes(row.status)) this.assertOpen(row);
      if (!projectMoves(row.status).includes(status)) {
        throw new HttpError(409, `A project can't go from ${PROJECT_STATUS_LABELS[row.status].toLowerCase()} to ${PROJECT_STATUS_LABELS[status].toLowerCase()}.`);
      }
      await updateProject(db, id, { status });
      await this.event(db, row, 'status_changed', auth, meta, { from: row.status, to: status });
      await this.audit(db, auth, meta, 'project.status_changed', row, { from: row.status, to: status });
    });
    return this.reload(auth, id);
  }

  async complete(auth: AuthContext, id: string, input: CompleteInput, meta: RequestMeta): Promise<ProjectDetailResponse> {
    await withTransaction(this.pool, async (db) => {
      const row = await this.lock(db, auth, id);
      this.assertOpen(row);
      if (!['in_progress', 'punch_list'].includes(row.status)) {
        throw new HttpError(409, `A project is completed from in progress or the punch list. This one is ${PROJECT_STATUS_LABELS[row.status].toLowerCase()}.`);
      }
      const work = await openWork(db, id);
      const problems = completionProblems({ openTasks: work.tasks, openPunchItems: work.punch, submittedPunchItems: work.submitted, pendingChangeOrders: work.pendingChangeOrders });
      if (problems.length) throw new HttpError(409, `Not ready to complete: ${problems.join(' ')}`, { problems: problems.join('\n') });
      if (input.signedOn > (await this.today(db))) throw invalid({ signedOn: "The sign-off date can't be in the future." });
      const outstanding = await this.outstanding(db, row);
      await updateProject(db, id, {
        status: 'completed',
        completedAt: new Date().toISOString(),
        completionSignedBy: input.signedBy,
        completionSignedOn: input.signedOn,
        completionNote: input.note ?? null,
      });
      const details = { signedBy: input.signedBy, signedOn: input.signedOn, outstandingCents: outstanding };
      await this.event(db, row, 'completed', auth, meta, details);
      await insertOpportunityActivity(db, {
        opportunityId: row.opportunity_id,
        kind: 'project_completed',
        authorId: auth.user.id,
        details: { projectId: id, number: row.number, title: row.title, outstandingCents: outstanding },
      });
      await this.audit(db, auth, meta, 'project.completed', row, details);
    });
    return this.reload(auth, id);
  }

  async cancel(auth: AuthContext, id: string, reason: string, meta: RequestMeta): Promise<ProjectDetailResponse> {
    await withTransaction(this.pool, async (db) => {
      const row = await this.lock(db, auth, id);
      this.assertOpen(row);
      await updateProject(db, id, { status: 'cancelled', cancelledAt: new Date().toISOString(), cancelReason: reason });
      // Change orders still in progress can no longer be approved.
      const pending = (await listChangeOrders(db, id)).filter((c) => c.status === 'draft' || c.status === 'sent');
      for (const c of pending) {
        await setChangeOrderStatus(db, c.id, 'void', { voidedBy: auth.user.id, voidReason: 'The project was cancelled.' });
        await this.event(db, row, 'change_order_voided', auth, meta, { number: c.number, reason: 'The project was cancelled.' });
      }
      const outstanding = await this.outstanding(db, row);
      await this.event(db, row, 'cancelled', auth, meta, { from: row.status, reason, outstandingCents: outstanding, voidedChangeOrders: pending.map((c) => c.number) });
      await this.audit(db, auth, meta, 'project.cancelled', row, { from: row.status, reason });
    });
    return this.reload(auth, id);
  }

  async reopen(auth: AuthContext, id: string, reason: string, meta: RequestMeta): Promise<ProjectDetailResponse> {
    await withTransaction(this.pool, async (db) => {
      const row = await this.lock(db, auth, id);
      if (!CLOSED.includes(row.status)) throw new HttpError(409, 'Only a completed or cancelled project can be reopened.');
      const to: ProjectStatus = row.status === 'completed' ? 'punch_list' : 'planning';
      await updateProject(
        db,
        id,
        row.status === 'completed'
          ? { status: to, completedAt: null, completionSignedBy: null, completionSignedOn: null, completionNote: null }
          : { status: to, cancelledAt: null, cancelReason: null },
      );
      const details = {
        from: row.status,
        to,
        reason,
        ...(row.status === 'completed' ? { previousSignOff: { signedBy: row.completion_signed_by, signedOn: row.completion_signed_on } } : { previousReason: row.cancel_reason }),
      };
      await this.event(db, row, 'reopened', auth, meta, details);
      await this.audit(db, auth, meta, 'project.reopened', row, details);
    });
    return this.reload(auth, id);
  }

  /** Revised contract minus payments received. */
  private async outstanding(db: Queryable, row: ProjectRow): Promise<number> {
    const { rows } = await db.query<{ approved: string; paid: string }>(
      `SELECT coalesce((SELECT sum(total_cents) FROM change_orders WHERE project_id = $1 AND status = 'approved'), 0) AS approved,
              coalesce((SELECT sum(amount_cents) FROM project_payments WHERE project_id = $1 AND voided_at IS NULL), 0) AS paid`,
      [row.id],
    );
    return Number(row.original_contract_cents) + Number(rows[0]!.approved) - Number(rows[0]!.paid);
  }

  // ---------------------------------------------------------------------------
  // Team, milestones and tasks
  // ---------------------------------------------------------------------------

  async addMember(auth: AuthContext, id: string, input: MemberInput, meta: RequestMeta): Promise<ProjectDetailResponse> {
    await withTransaction(this.pool, async (db) => {
      const row = await this.lock(db, auth, id);
      this.assertOpen(row);
      const user = await this.activePerson(db, input.userId, 'userId');
      if (input.role === 'project_manager' && !hasPermission(user.role, 'projects:write')) throw invalid({ role: "This person can't manage projects. Choose another role." });
      const members = await listMembers(db, id);
      const existing = members.find((m) => m.user.id === user.id);
      if (existing?.role === input.role) return;
      if (existing) await setMemberRole(db, id, user.id, input.role);
      else await insertMember(db, id, user.id, input.role, auth.user.id);
      await this.event(db, row, 'member_added', auth, meta, { userId: user.id, name: user.fullName, role: input.role, ...(existing ? { previousRole: existing.role } : {}) });
    });
    return this.reload(auth, id);
  }

  async removeMember(auth: AuthContext, id: string, userId: string, meta: RequestMeta): Promise<ProjectDetailResponse> {
    await withTransaction(this.pool, async (db) => {
      const row = await this.lock(db, auth, id);
      this.assertOpen(row);
      if (row.project_manager_user_id === userId) throw new HttpError(409, 'This person is the project manager. Choose another project manager first.');
      const c = await memberCommitments(db, id, userId);
      if (c.tasks || c.visits) {
        const parts = [c.tasks ? `${c.tasks} open task${c.tasks === 1 ? '' : 's'}` : null, c.visits ? `${c.visits} upcoming visit${c.visits === 1 ? '' : 's'}` : null].filter(Boolean);
        throw new HttpError(409, `Reassign their ${parts.join(' and ')} first.`);
      }
      const user = await findUser(db, userId);
      if (!(await deleteMember(db, id, userId))) throw new HttpError(404, 'This person is not on the project.');
      await this.event(db, row, 'member_removed', auth, meta, { userId, name: user?.fullName ?? null });
    });
    return this.reload(auth, id);
  }

  async addMilestone(auth: AuthContext, id: string, input: { title: string; dueOn?: string | null }, meta: RequestMeta): Promise<ProjectDetailResponse> {
    await withTransaction(this.pool, async (db) => {
      const row = await this.lock(db, auth, id);
      this.assertOpen(row);
      const milestoneId = await insertMilestone(db, id, { title: input.title, dueOn: input.dueOn ?? null });
      await this.event(db, row, 'milestone_added', auth, meta, { milestoneId, title: input.title, dueOn: input.dueOn ?? null });
    });
    return this.reload(auth, id);
  }

  async updateMilestone(auth: AuthContext, id: string, milestoneId: string, patch: MilestoneUpdateInput, meta: RequestMeta): Promise<ProjectDetailResponse> {
    await withTransaction(this.pool, async (db) => {
      const row = await this.lock(db, auth, id);
      this.assertOpen(row);
      const m = await findMilestone(db, id, milestoneId);
      if (!m) throw new HttpError(404, 'Milestone not found.');
      const changes: Record<string, { from: unknown; to: unknown }> = {};
      if (patch.title !== undefined && patch.title !== m.title) changes.title = { from: m.title, to: patch.title };
      if (patch.dueOn !== undefined && patch.dueOn !== m.due_on) changes.dueOn = { from: m.due_on, to: patch.dueOn };
      if (patch.position !== undefined && patch.position !== m.position) changes.position = { from: m.position, to: patch.position };
      const completing = patch.completed !== undefined && patch.completed !== (m.completed_at !== null);
      if (!Object.keys(changes).length && !completing) return;
      await updateMilestone(db, milestoneId, {
        title: changes.title ? patch.title : undefined,
        dueOn: changes.dueOn ? patch.dueOn : undefined,
        position: changes.position ? patch.position : undefined,
        completedBy: completing ? (patch.completed ? auth.user.id : null) : undefined,
      });
      if (Object.keys(changes).length) await this.event(db, row, 'milestone_updated', auth, meta, { milestoneId, title: m.title, changes });
      if (completing) await this.event(db, row, patch.completed ? 'milestone_completed' : 'milestone_updated', auth, meta, { milestoneId, title: m.title, completed: patch.completed });
      await touchProject(db, id);
    });
    return this.reload(auth, id);
  }

  async addTask(auth: AuthContext, id: string, input: TaskCreateInput, meta: RequestMeta): Promise<ProjectDetailResponse> {
    await withTransaction(this.pool, async (db) => {
      const row = await this.lock(db, auth, id);
      this.assertOpen(row);
      if (!can(auth, 'projects:write')) {
        // Field crew submit punch items on their projects; a project manager approves them.
        if (input.kind !== 'punch') throw new HttpError(403, 'You can submit punch list items. A project manager adds tasks.');
        if (input.assigneeUserId || input.milestoneId || input.dueOn) throw invalid({ title: 'Describe the item and where it is; the project manager assigns it.' });
        const taskId = await insertTask(db, id, {
          kind: 'punch',
          status: 'submitted',
          title: input.title,
          description: input.description ?? null,
          location: input.location ?? null,
          assigneeUserId: null,
          milestoneId: null,
          dueOn: null,
          createdBy: auth.user.id,
        });
        await this.event(db, row, 'task_added', auth, meta, { taskId, kind: 'punch', title: input.title, submitted: true });
        await touchProject(db, id);
        return;
      }
      await this.checkTaskLinks(db, row, input, auth, meta);
      const taskId = await insertTask(db, id, {
        kind: input.kind,
        title: input.title,
        description: input.description ?? null,
        location: input.location ?? null,
        assigneeUserId: input.assigneeUserId ?? null,
        milestoneId: input.milestoneId ?? null,
        dueOn: input.dueOn ?? null,
        createdBy: auth.user.id,
      });
      await this.event(db, row, 'task_added', auth, meta, { taskId, kind: input.kind, title: input.title, assigneeUserId: input.assigneeUserId ?? null });
      await touchProject(db, id);
    });
    return this.reload(auth, id);
  }

  private async checkTaskLinks(db: Db, row: ProjectRow, input: { assigneeUserId?: string | null; milestoneId?: string | null }, auth: AuthContext, meta: RequestMeta) {
    if (input.milestoneId && !(await findMilestone(db, row.id, input.milestoneId))) throw invalid({ milestoneId: "Choose one of this project's milestones." });
    if (input.assigneeUserId) await this.ensureMember(db, row, await this.activePerson(db, input.assigneeUserId, 'assigneeUserId'), auth, meta);
  }

  /** Managers change anything; field crew only the status of their own tasks and punch items. */
  async updateTask(auth: AuthContext, id: string, taskId: string, patch: TaskUpdateInput, meta: RequestMeta): Promise<ProjectDetailResponse> {
    await withTransaction(this.pool, async (db) => {
      const row = await this.lock(db, auth, id);
      this.assertOpen(row);
      const task = await findTask(db, id, taskId);
      if (!task) throw new HttpError(404, 'Task not found.');
      if (patch.status === 'submitted') throw invalid({ status: 'Only field crew submit punch items.' });
      if (!can(auth, 'projects:write')) {
        const onlyStatus = Object.keys(patch).every((k) => k === 'status');
        if (!onlyStatus || task.assignee?.id !== auth.user.id) throw new HttpError(403, 'You can update the status of tasks assigned to you.');
        if (patch.status && !FIELD_TASK_STATUSES[task.kind].includes(patch.status)) {
          throw new HttpError(
            403,
            task.kind === 'punch'
              ? 'A project manager closes punch list items. Mark it in progress and post an update when it is fixed.'
              : `A project manager marks tasks ${TASK_STATUS_LABELS[patch.status].toLowerCase()}.`,
          );
        }
      }
      if (task.status === 'submitted' && patch.status !== undefined) throw new HttpError(409, 'Approve or reject this submitted item first.');
      await this.checkTaskLinks(db, row, patch, auth, meta);
      const current: Record<string, unknown> = {
        title: task.title,
        description: task.description,
        location: task.location,
        assigneeUserId: task.assignee?.id ?? null,
        milestoneId: task.milestoneId,
        dueOn: task.dueOn,
        status: task.status,
      };
      const fields: Partial<Record<TaskField, unknown>> = {};
      const changes: Record<string, { from: unknown; to: unknown }> = {};
      for (const [k, v] of Object.entries(patch)) {
        if (v === undefined || v === current[k]) continue;
        fields[k as TaskField] = v;
        changes[k] = { from: current[k], to: v };
      }
      if (!Object.keys(fields).length) return;
      const completedBy = fields.status === undefined ? undefined : fields.status === 'done' ? auth.user.id : null;
      await updateTask(db, taskId, fields, completedBy);
      await this.event(db, row, 'task_updated', auth, meta, { taskId, kind: task.kind, title: task.title, changes });
      await touchProject(db, id);
    });
    return this.reload(auth, id);
  }

  /** A project manager approves a submitted punch item (optionally assigning it) or rejects it with a reason. */
  async reviewTask(auth: AuthContext, id: string, taskId: string, input: TaskReviewInput, meta: RequestMeta): Promise<ProjectDetailResponse> {
    await withTransaction(this.pool, async (db) => {
      const row = await this.lock(db, auth, id);
      this.assertOpen(row);
      const task = await findTask(db, id, taskId);
      if (!task) throw new HttpError(404, 'Task not found.');
      if (task.status !== 'submitted') throw new HttpError(409, 'This item is not awaiting approval.');
      if (input.decision === 'approve') {
        await this.checkTaskLinks(db, row, { assigneeUserId: input.assigneeUserId ?? null }, auth, meta);
        await updateTask(db, taskId, { status: 'open', ...(input.assigneeUserId ? { assigneeUserId: input.assigneeUserId } : {}) });
      } else {
        await updateTask(db, taskId, { status: 'cancelled' });
      }
      await this.event(db, row, 'task_updated', auth, meta, {
        taskId,
        kind: task.kind,
        title: task.title,
        approval: input.decision === 'approve' ? 'approved' : 'rejected',
        submittedBy: task.createdBy?.fullName ?? null,
        ...(input.reason ? { reason: input.reason } : {}),
        changes: { status: { from: 'submitted', to: input.decision === 'approve' ? 'open' : 'cancelled' } },
      });
      await touchProject(db, id);
    });
    return this.reload(auth, id);
  }

  // ---------------------------------------------------------------------------
  // Installation schedule
  // ---------------------------------------------------------------------------

  /** The crew as active people, without repeats. One lookup at a time: `db` is a transaction's client. */
  private async activeCrew(db: Db, crew: string[]) {
    const people = [];
    for (const userId of new Set(crew)) people.push(await this.activePerson(db, userId, 'crew'));
    return people;
  }

  private async checkCrew(db: Db, crew: string[], startsAt: string, endsAt: string, exceptEntryId: string | null, confirmOverlap: boolean | undefined) {
    const people = await this.activeCrew(db, crew);
    if (confirmOverlap) return people;
    const conflicts = await scheduleConflicts(db, people.map((p) => p.id), startsAt, endsAt, exceptEntryId);
    if (conflicts.length) {
      const list = conflicts
        .map((c) => `${c.user_name} is booked for "${c.title}" on ${projectNumber(c.project_number)}, ${fmtDate(c.starts_at.toISOString(), this.options.timeZone)} to ${fmtDate(c.ends_at.toISOString(), this.options.timeZone)}`)
        .join('; ');
      throw new HttpError(409, `Double booking: ${list}. Change the time or crew, or confirm the overlap.`, { crew: list });
    }
    return people;
  }

  async addVisit(auth: AuthContext, id: string, input: ScheduleCreateInput, meta: RequestMeta): Promise<ProjectDetailResponse> {
    await withTransaction(this.pool, async (db) => {
      const row = await this.lock(db, auth, id);
      this.assertOpen(row);
      const crew = await this.checkCrew(db, input.crew, input.startsAt, input.endsAt, null, input.confirmOverlap);
      const entryId = await insertScheduleEntry(db, id, { title: input.title, startsAt: input.startsAt, endsAt: input.endsAt, notes: input.notes ?? null, createdBy: auth.user.id });
      await setCrew(db, entryId, crew.map((c) => c.id));
      for (const c of crew) await this.ensureMember(db, row, c, auth, meta);
      await this.event(db, row, 'schedule_added', auth, meta, {
        entryId,
        title: input.title,
        startsAt: input.startsAt,
        endsAt: input.endsAt,
        crew: crew.map((c) => c.fullName),
        ...(input.confirmOverlap ? { overlapConfirmed: true } : {}),
      });
      await touchProject(db, id);
    });
    return this.reload(auth, id);
  }

  async updateVisit(auth: AuthContext, id: string, entryId: string, patch: ScheduleUpdateInput, meta: RequestMeta): Promise<ProjectDetailResponse> {
    await withTransaction(this.pool, async (db) => {
      const row = await this.lock(db, auth, id);
      this.assertOpen(row);
      const entry = await scheduleEntryRow(db, id, entryId);
      if (!entry) throw new HttpError(404, 'Visit not found.');
      const [current] = await listSchedule(db, id, entryId);
      const startsAt = patch.startsAt ?? entry.starts_at.toISOString();
      const endsAt = patch.endsAt ?? entry.ends_at.toISOString();
      if (new Date(endsAt) <= new Date(startsAt)) throw invalid({ endsAt: 'The visit must end after it starts.' });
      const status = patch.status ?? entry.status;
      const crewIds = patch.crew ?? current!.crew.map((c) => c.id);
      const timesOrCrewChanged = patch.startsAt !== undefined || patch.endsAt !== undefined || patch.crew !== undefined || (patch.status === 'scheduled' && entry.status !== 'scheduled');
      const crew = status === 'scheduled' && timesOrCrewChanged ? await this.checkCrew(db, crewIds, startsAt, endsAt, entryId, patch.confirmOverlap) : null;
      await updateScheduleEntry(db, entryId, { title: patch.title, startsAt: patch.startsAt, endsAt: patch.endsAt, notes: patch.notes, status: patch.status });
      if (patch.crew) {
        const people = crew ?? (await this.activeCrew(db, patch.crew));
        await setCrew(db, entryId, people.map((p) => p.id));
        for (const p of people) await this.ensureMember(db, row, p, auth, meta);
      }
      const changes: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(patch)) if (v !== undefined && k !== 'confirmOverlap') changes[k] = v;
      await this.event(db, row, 'schedule_updated', auth, meta, { entryId, title: entry.title, changes, ...(patch.confirmOverlap ? { overlapConfirmed: true } : {}) });
      await touchProject(db, id);
    });
    return this.reload(auth, id);
  }

  // ---------------------------------------------------------------------------
  // Vendors and materials
  // ---------------------------------------------------------------------------

  vendors(q: { q?: string; includeInactive?: string }): Promise<Vendor[]> {
    return listVendors(this.pool, { q: q.q, includeInactive: q.includeInactive === 'true' });
  }

  async createVendor(auth: AuthContext, input: VendorCreateInput, meta: RequestMeta): Promise<Vendor> {
    try {
      return await withTransaction(this.pool, async (db) => {
        const id = await insertVendor(db, input as Partial<Record<VendorField, unknown>>, auth.user.id);
        await recordAudit(db, { action: 'vendor.created', actor: actorOf(auth), ...meta, details: { vendorId: id, name: input.name, kind: input.kind } });
        return (await findVendor(db, id))!;
      });
    } catch (err) {
      if (pgCode(err).constraint === 'vendors_active_name') throw invalid({ name: 'An active vendor already has this name.' });
      throw err;
    }
  }

  async updateVendor(auth: AuthContext, id: string, patch: VendorUpdateInput, meta: RequestMeta): Promise<Vendor> {
    try {
      return await withTransaction(this.pool, async (db) => {
        const vendor = await findVendor(db, id, { forUpdate: true });
        if (!vendor) throw new HttpError(404, 'Vendor not found.');
        const fields: Partial<Record<VendorField, unknown>> = {};
        const changes: Record<string, { from: unknown; to: unknown }> = {};
        for (const [k, v] of Object.entries(patch)) {
          const before = vendor[k as keyof Vendor];
          if (v === undefined || v === before) continue;
          fields[k as VendorField] = v;
          changes[k] = { from: before, to: v };
        }
        if (!Object.keys(fields).length) return vendor;
        await updateVendor(db, id, fields);
        await recordAudit(db, { action: 'vendor.updated', actor: actorOf(auth), ...meta, details: { vendorId: id, name: vendor.name, changes } });
        return (await findVendor(db, id))!;
      });
    } catch (err) {
      if (pgCode(err).constraint === 'vendors_active_name') throw invalid({ name: 'An active vendor already has this name.' });
      throw err;
    }
  }

  private async checkMaterialLinks(db: Db, projectId: string, input: { vendorId?: string | null; scopeItemId?: string | null }, currentVendorId: string | null) {
    if (input.vendorId && input.vendorId !== currentVendorId) {
      const vendor = await findVendor(db, input.vendorId);
      if (!vendor || !vendor.active) throw invalid({ vendorId: 'Choose an active vendor.' });
    }
    if (input.scopeItemId) {
      const { rowCount } = await db.query('SELECT 1 FROM project_scope_items WHERE project_id = $1 AND id = $2', [projectId, input.scopeItemId]);
      if (!rowCount) throw invalid({ scopeItemId: "Choose a line of this project's scope." });
    }
  }

  /** Fills in the order and receipt dates when the status moves on without them. */
  private async materialDates(db: Db, status: string | undefined, input: { orderedOn?: string | null; receivedOn?: string | null }, current: { orderedOn: string | null; receivedOn: string | null }) {
    const out: { orderedOn?: string; receivedOn?: string } = {};
    if (!status) return out;
    const today = await this.today(db);
    if (['ordered', 'received', 'installed'].includes(status) && input.orderedOn === undefined && !current.orderedOn) out.orderedOn = today;
    if (['received', 'installed'].includes(status) && input.receivedOn === undefined && !current.receivedOn) out.receivedOn = today;
    return out;
  }

  async addMaterial(auth: AuthContext, id: string, input: MaterialCreateInput, meta: RequestMeta): Promise<ProjectDetailResponse> {
    await withTransaction(this.pool, async (db) => {
      const row = await this.lock(db, auth, id);
      this.assertOpen(row);
      await this.checkMaterialLinks(db, id, input, null);
      const dates = await this.materialDates(db, input.status, input, { orderedOn: null, receivedOn: null });
      const materialId = await insertMaterial(db, id, { ...input, ...dates } as Partial<Record<MaterialField, unknown>>, auth.user.id);
      await this.event(db, row, 'material_added', auth, meta, { materialId, description: input.description, status: input.status });
      await touchProject(db, id);
    });
    return this.reload(auth, id);
  }

  async updateMaterial(auth: AuthContext, id: string, materialId: string, patch: MaterialUpdateInput, meta: RequestMeta): Promise<ProjectDetailResponse> {
    await withTransaction(this.pool, async (db) => {
      const row = await this.lock(db, auth, id);
      this.assertOpen(row);
      const m = await findMaterial(db, id, materialId);
      if (!m) throw new HttpError(404, 'Material not found.');
      await this.checkMaterialLinks(db, id, patch, m.vendor?.id ?? null);
      const current: Record<string, unknown> = { ...m, vendorId: m.vendor?.id ?? null };
      const fields: Partial<Record<MaterialField, unknown>> = {};
      const changes: Record<string, { from: unknown; to: unknown }> = {};
      const merged = { ...patch, ...(patch.status && patch.status !== m.status ? await this.materialDates(db, patch.status, patch, m) : {}) };
      for (const [k, v] of Object.entries(merged)) {
        if (v === undefined || v === current[k]) continue;
        fields[k as MaterialField] = v;
        changes[k] = { from: current[k], to: v };
      }
      if (!Object.keys(fields).length) return;
      await updateMaterial(db, materialId, fields);
      await this.event(db, row, 'material_updated', auth, meta, { materialId, description: m.description, changes });
      await touchProject(db, id);
    });
    return this.reload(auth, id);
  }

  // ---------------------------------------------------------------------------
  // Change orders
  // ---------------------------------------------------------------------------

  private async changeOrderDetail(db: Queryable, row: ProjectRow, co: ChangeOrderRow): Promise<ChangeOrderDetail> {
    const [lines, approval] = await queryAll(db, [() => changeOrderLines(db, co.id), () => findApproval(db, co.id)]);
    const content: ChangeOrderContent = {
      title: co.title,
      reason: co.reason ?? '',
      scheduleImpactDays: co.schedule_impact_days,
      taxRateBp: co.tax_rate_bp,
      billing: co.billing,
      lines,
    };
    const totals = calculateChangeOrder(content);
    return {
      ...toChangeOrderSummary(co),
      projectId: row.id,
      projectNumber: row.number,
      content,
      totals,
      problems: co.status === 'draft' ? changeOrderProblems(content) : [],
      sentBy: co.sent_by ? { id: co.sent_by, fullName: co.sent_by_name ?? '' } : null,
      approval,
      voidedAt: co.voided_at?.toISOString() ?? null,
      voidReason: co.void_reason,
      createdBy: co.created_by ? { id: co.created_by, fullName: co.created_by_name ?? '' } : null,
      createdAt: co.created_at.toISOString(),
    };
  }

  /** Change orders carry prices: not for field crew. */
  private requireMoneyView(auth: AuthContext) {
    if (accessOf(auth).fieldOnly) throw new HttpError(403, "You don't have permission to do that.");
  }

  async getChangeOrder(auth: AuthContext, id: string, number: number): Promise<ChangeOrderDetail> {
    this.requireMoneyView(auth);
    const row = await findProject(this.pool, id);
    if (!row) throw notFound();
    const co = await findChangeOrder(this.pool, id, number);
    if (!co) throw new HttpError(404, 'Change order not found.');
    return this.changeOrderDetail(this.pool, row, co);
  }

  private async lockChangeOrder(db: Db, auth: AuthContext, id: string, number: number) {
    const row = await this.lock(db, auth, id);
    const co = await findChangeOrder(db, id, number, { forUpdate: true });
    if (!co) throw new HttpError(404, 'Change order not found.');
    return { row, co };
  }

  async createChangeOrder(auth: AuthContext, id: string, input: { title?: string | null }, meta: RequestMeta): Promise<ChangeOrderDetail> {
    const number = await withTransaction(this.pool, async (db) => {
      const row = await this.lock(db, auth, id);
      this.assertOpen(row);
      const { rows: [v] } = await db.query<{ tax_rate_bp: number }>('SELECT tax_rate_bp FROM estimate_versions WHERE id = $1', [row.estimate_version_id]);
      const n = await insertChangeOrder(db, id, { title: input.title ?? 'Change order', taxRateBp: v!.tax_rate_bp, createdBy: auth.user.id });
      await this.event(db, row, 'change_order_created', auth, meta, { number: n, title: input.title ?? 'Change order' });
      await touchProject(db, id);
      return n;
    });
    return this.getChangeOrder(auth, id, number);
  }

  async saveChangeOrder(auth: AuthContext, id: string, number: number, input: ChangeOrderDraftInput, meta: RequestMeta): Promise<ChangeOrderDetail> {
    await withTransaction(this.pool, async (db) => {
      const { row, co } = await this.lockChangeOrder(db, auth, id, number);
      this.assertOpen(row);
      if (co.status !== 'draft') throw new HttpError(409, `${changeOrderNumber(number)} was ${co.status === 'void' ? 'voided' : 'sent to the customer'} and can't be changed. Create a new change order instead.`);
      const totals = calculateChangeOrder({ lines: input.lines.map((l, i) => ({ ...l, key: String(i), description: l.description ?? '' })), taxRateBp: input.taxRateBp });
      await saveChangeOrderDraft(db, co.id, {
        title: input.title,
        reason: input.reason ?? null,
        scheduleImpactDays: input.scheduleImpactDays,
        taxRateBp: input.taxRateBp,
        billing: input.billing,
        lines: input.lines.map((l) => ({ ...l, description: l.description ?? null })),
        subtotalCents: totals.subtotalCents,
        taxCents: totals.taxCents,
        totalCents: totals.totalCents,
      });
      await this.event(db, row, 'change_order_saved', auth, meta, { number, title: input.title, totalCents: totals.totalCents, lines: input.lines.length });
    });
    return this.getChangeOrder(auth, id, number);
  }

  async sendChangeOrder(auth: AuthContext, id: string, number: number, meta: RequestMeta): Promise<ChangeOrderDetail> {
    await withTransaction(this.pool, async (db) => {
      const { row, co } = await this.lockChangeOrder(db, auth, id, number);
      this.assertOpen(row);
      if (co.status !== 'draft') throw new HttpError(409, `${changeOrderNumber(number)} has already been sent.`);
      const detail = await this.changeOrderDetail(db, row, co);
      if (detail.problems.length) throw new HttpError(422, detail.problems[0]!, { problems: detail.problems.join('\n') });
      await setChangeOrderStatus(db, co.id, 'sent', { sentBy: auth.user.id });
      const details = { number, title: co.title, totalCents: detail.totals.totalCents, scheduleImpactDays: co.schedule_impact_days };
      await this.event(db, row, 'change_order_sent', auth, meta, details);
      await this.audit(db, auth, meta, 'project.change_order_sent', row, details);
    });
    return this.getChangeOrder(auth, id, number);
  }

  /** Records the customer's approval: adds the scope, a billing item and procurement; raises the revised contract. */
  async approveChangeOrder(auth: AuthContext, id: string, number: number, input: ApproveInput, meta: RequestMeta): Promise<ChangeOrderDetail> {
    await withTransaction(this.pool, async (db) => {
      const { row, co } = await this.lockChangeOrder(db, auth, id, number);
      this.assertOpen(row);
      if (co.status !== 'sent') throw new HttpError(409, co.status === 'draft' ? `Send ${changeOrderNumber(number)} to the customer before recording their approval.` : `${changeOrderNumber(number)} is ${co.status}.`);
      const decidedAt = this.decisionTime(input.decidedAt, co);
      const detail = await this.changeOrderDetail(db, row, co);
      await insertApproval(db, { changeOrderId: co.id, decision: 'approved', signerName: input.signerName, method: input.method, decidedAt, reason: null, note: input.note ?? null, recordedBy: auth.user.id });
      await setChangeOrderStatus(db, co.id, 'approved', { decidedAt });

      const label = `${changeOrderNumber(number)}: ${co.title}`;
      const scopeIds = await appendScope(
        db,
        id,
        detail.content.lines.map((l) => ({
          source: 'change_order',
          estimateItemId: null,
          changeOrderId: co.id,
          sectionTitle: label,
          sectionKind: 'change_order',
          kind: l.kind,
          catalogItemId: null,
          name: l.name,
          description: l.description || null,
          quantity: l.quantity,
          unit: l.unit,
          unitPriceCents: l.unitPriceCents,
          amountCents: detail.totals.lineAmounts[l.key]!,
          taxable: l.taxable,
        })),
      );
      for (const [i, l] of detail.content.lines.entries()) {
        if (l.kind === 'material' && l.unitPriceCents > 0) await insertMaterial(db, id, { scopeItemId: scopeIds[i], description: l.name, quantity: l.quantity, unit: l.unit }, auth.user.id);
      }
      if (detail.totals.totalCents !== 0) {
        await insertPaymentItem(db, id, {
          kind: 'change_order',
          label: detail.totals.totalCents < 0 ? `Credit, ${label}` : label,
          dueText: detail.totals.totalCents < 0 ? 'Applied to the balance' : CHANGE_ORDER_BILLING_LABELS[co.billing],
          amountCents: detail.totals.totalCents,
          source: 'change_order',
          changeOrderId: co.id,
        });
      }
      // The schedule impact moves the target completion date.
      let target: { from: string; to: string } | null = null;
      if (co.schedule_impact_days && row.target_completion_on) {
        const { rows: [d] } = await db.query<{ d: string }>(`SELECT to_char($1::date + $2::int, 'YYYY-MM-DD') AS d`, [row.target_completion_on, co.schedule_impact_days]);
        target = { from: row.target_completion_on, to: d!.d };
        if (row.start_on && target.to < row.start_on) target = null;
        else await updateProject(db, id, { targetCompletionOn: target.to });
      }
      const revised = (await this.outstanding(db, row)) + (await this.paid(db, id));
      const details = {
        number,
        title: co.title,
        totalCents: detail.totals.totalCents,
        signerName: input.signerName,
        method: input.method,
        decidedAt,
        revisedContractCents: revised,
        ...(target ? { targetCompletionOn: target } : {}),
      };
      await this.event(db, row, 'change_order_approved', auth, meta, details);
      await insertOpportunityActivity(db, {
        opportunityId: row.opportunity_id,
        kind: 'change_order_approved',
        authorId: auth.user.id,
        details: { projectId: id, projectNumber: row.number, number, title: co.title, totalCents: detail.totals.totalCents, revisedContractCents: revised },
      });
      await this.audit(db, auth, meta, 'project.change_order_approved', row, details);
      await touchProject(db, id);
    });
    return this.getChangeOrder(auth, id, number);
  }

  private async paid(db: Queryable, projectId: string): Promise<number> {
    const { rows } = await db.query<{ paid: string }>('SELECT coalesce(sum(amount_cents), 0) AS paid FROM project_payments WHERE project_id = $1 AND voided_at IS NULL', [projectId]);
    return Number(rows[0]!.paid);
  }

  private decisionTime(given: string | undefined, co: ChangeOrderRow): string {
    const at = given ? new Date(given) : new Date();
    if (at.getTime() > Date.now() + 5 * 60_000) throw invalid({ decidedAt: "The decision can't be in the future." });
    if (co.sent_at && at.getTime() < co.sent_at.getTime() - 60_000) throw invalid({ decidedAt: 'The decision must come after the change order was sent.' });
    return at.toISOString();
  }

  async rejectChangeOrder(auth: AuthContext, id: string, number: number, input: RejectInput, meta: RequestMeta): Promise<ChangeOrderDetail> {
    await withTransaction(this.pool, async (db) => {
      const { row, co } = await this.lockChangeOrder(db, auth, id, number);
      if (co.status !== 'sent') throw new HttpError(409, co.status === 'draft' ? `${changeOrderNumber(number)} hasn't been sent to the customer.` : `${changeOrderNumber(number)} is ${co.status}.`);
      const decidedAt = this.decisionTime(input.decidedAt, co);
      await insertApproval(db, { changeOrderId: co.id, decision: 'rejected', signerName: null, method: null, decidedAt, reason: input.reason, note: input.note ?? null, recordedBy: auth.user.id });
      await setChangeOrderStatus(db, co.id, 'rejected', { decidedAt });
      const details = { number, title: co.title, reason: input.reason, decidedAt };
      await this.event(db, row, 'change_order_rejected', auth, meta, details);
      await this.audit(db, auth, meta, 'project.change_order_rejected', row, details);
    });
    return this.getChangeOrder(auth, id, number);
  }

  async voidChangeOrder(auth: AuthContext, id: string, number: number, reason: string, meta: RequestMeta): Promise<ChangeOrderDetail> {
    await withTransaction(this.pool, async (db) => {
      const { row, co } = await this.lockChangeOrder(db, auth, id, number);
      if (co.status === 'approved') throw new HttpError(409, `${changeOrderNumber(number)} was approved and is part of the contract. Record a further change order to reverse it.`);
      if (co.status !== 'draft' && co.status !== 'sent') throw new HttpError(409, `${changeOrderNumber(number)} is already ${co.status}.`);
      await setChangeOrderStatus(db, co.id, 'void', { voidedBy: auth.user.id, voidReason: reason });
      const details = { number, title: co.title, reason, from: co.status };
      await this.event(db, row, 'change_order_voided', auth, meta, details);
      await this.audit(db, auth, meta, 'project.change_order_voided', row, details);
    });
    return this.getChangeOrder(auth, id, number);
  }

  async changeOrderPdf(auth: AuthContext, id: string, number: number, meta: RequestMeta): Promise<{ buffer: Buffer; filename: string }> {
    const detail = await this.getChangeOrder(auth, id, number);
    const row = (await findProject(this.pool, id))!;
    const [business, property, approvedBefore] = await Promise.all([
      getSettings(this.pool),
      propertyFor(this.pool, row.property_id),
      this.pool.query<{ total: string }>(
        `SELECT coalesce(sum(total_cents), 0) AS total FROM change_orders WHERE project_id = $1 AND status = 'approved' AND number <> $2`,
        [id, number],
      ),
    ]);
    const buffer = await renderChangeOrderPdf({
      changeOrder: detail,
      project: { number: row.number, title: row.title },
      estimateNumber: row.estimate_number,
      client: { name: row.customer_name, email: row.customer_email, phone: row.customer_phone },
      property: property?.address ?? null,
      business,
      contract: {
        originalCents: Number(row.original_contract_cents),
        otherApprovedCents: Number(approvedBefore.rows[0]!.total),
      },
      date: (detail.sentAt ?? new Date().toISOString()),
      timeZone: this.options.timeZone,
    });
    await withTransaction(this.pool, (db) => this.event(db, row, 'pdf_generated', auth, meta, { changeOrder: number, status: detail.status, bytes: buffer.length }));
    const suffix = detail.status === 'draft' ? '-DRAFT' : detail.status === 'approved' ? '-APPROVED' : '';
    return { buffer, filename: `Velluto-Change-Order-${projectNumber(row.number)}-${changeOrderNumber(number)}${suffix}.pdf` };
  }

  // ---------------------------------------------------------------------------
  // Money: billing schedule, payments, budgets and costs
  // ---------------------------------------------------------------------------

  async updatePaymentItem(auth: AuthContext, id: string, itemId: string, patch: PaymentItemUpdateInput, meta: RequestMeta): Promise<ProjectDetailResponse> {
    await withTransaction(this.pool, async (db) => {
      const row = await this.lock(db, auth, id);
      const item = (await listPaymentItems(db, id)).find((i) => i.id === itemId);
      if (!item) throw new HttpError(404, 'Payment schedule item not found.');
      if (patch.milestoneId && !(await findMilestone(db, id, patch.milestoneId))) throw invalid({ milestoneId: "Choose one of this project's milestones." });
      const changes: Record<string, { from: unknown; to: unknown }> = {};
      if (patch.dueOn !== undefined && patch.dueOn !== item.due_on) changes.dueOn = { from: item.due_on, to: patch.dueOn };
      if (patch.milestoneId !== undefined && patch.milestoneId !== item.milestone_id) changes.milestoneId = { from: item.milestone_id, to: patch.milestoneId };
      if (!Object.keys(changes).length) return;
      await updatePaymentItem(db, itemId, { dueOn: changes.dueOn ? patch.dueOn : undefined, milestoneId: changes.milestoneId ? patch.milestoneId : undefined });
      await this.event(db, row, 'payment_item_updated', auth, meta, { itemId, label: item.label, changes });
      await touchProject(db, id);
    });
    return this.reload(auth, id);
  }

  async recordPayment(auth: AuthContext, id: string, input: PaymentInput, meta: RequestMeta): Promise<ProjectDetailResponse> {
    await withTransaction(this.pool, async (db) => {
      const row = await this.lock(db, auth, id);
      if (input.receivedOn > (await this.today(db))) throw invalid({ receivedOn: "A payment can't be received in the future." });
      let label: string | null = null;
      let paymentItemId = input.paymentItemId ?? null;
      let invoiceLabel: string | null = null;
      if (input.invoiceId) {
        const inv = await findInvoice(db, input.invoiceId);
        if (!inv || inv.project_id !== id) throw invalid({ invoiceId: "Choose one of this project's invoices." });
        if (inv.status !== 'issued') throw invalid({ invoiceId: 'Payments are applied to issued invoices only.' });
        invoiceLabel = invoiceNumber(inv.number);
        // A payment for a one-item invoice also counts against that billing item.
        const charges = (await invoiceLines(db, inv.id)).filter((l) => l.amountCents > 0);
        if (!paymentItemId && charges.length === 1) paymentItemId = charges[0]!.paymentItemId;
      }
      if (paymentItemId) {
        const item = (await listPaymentItems(db, id)).find((i) => i.id === paymentItemId);
        if (!item) throw invalid({ paymentItemId: "Choose one of this project's scheduled payments." });
        if (Number(item.amount_cents) < 0) throw invalid({ paymentItemId: 'A credit is not paid. Choose another scheduled payment.' });
        label = item.label;
      }
      const outstanding = await this.outstanding(db, row);
      if (input.amountCents > outstanding && !input.confirmOverpayment) {
        const message =
          outstanding <= 0
            ? `Nothing is outstanding on ${projectNumber(row.number)}. Confirm to record this payment anyway.`
            : `This is ${formatUsd(input.amountCents - outstanding)} more than the outstanding balance of ${formatUsd(outstanding)}. Confirm to record it anyway.`;
        throw new HttpError(409, message, { amountCents: message });
      }
      const paymentId = await insertPayment(db, id, {
        paymentItemId,
        receivedOn: input.receivedOn,
        amountCents: input.amountCents,
        method: input.method,
        reference: input.reference ?? null,
        note: input.note ?? null,
        recordedBy: auth.user.id,
      });
      // Every payment gets the next receipt number, and is applied to open invoices (this one first).
      const receipt = await takeNumber(db, 'receipt');
      await insertReceipt(db, paymentId, receipt);
      const details = {
        paymentId,
        receipt: receiptNumber(receipt),
        amountCents: input.amountCents,
        method: input.method,
        receivedOn: input.receivedOn,
        item: label,
        ...(invoiceLabel ? { invoice: invoiceLabel } : {}),
        outstandingCents: outstanding - input.amountCents,
      };
      await this.event(db, row, 'payment_recorded', auth, meta, details);
      const applied = await applyCredit(db, { projectId: id, actorId: auth.user.id, meta, paymentId, firstInvoiceId: input.invoiceId ?? null, receiptNumbers: { [paymentId]: receipt } });
      await this.audit(db, auth, meta, 'project.payment_recorded', row, { ...details, appliedTo: applied.map((a) => ({ invoice: invoiceNumber(a.invoiceNumber), amountCents: a.amountCents })) });
      await touchProject(db, id);
    });
    return this.reload(auth, id);
  }

  async voidPayment(auth: AuthContext, id: string, paymentId: string, reason: string, meta: RequestMeta): Promise<ProjectDetailResponse> {
    await withTransaction(this.pool, async (db) => {
      const row = await this.lock(db, auth, id);
      const { rows: [existing] } = await db.query<{ voided_at: Date | null }>('SELECT voided_at FROM project_payments WHERE project_id = $1 AND id = $2 FOR UPDATE', [id, paymentId]);
      if (!existing) throw new HttpError(404, 'Payment not found.');
      if (existing.voided_at) throw new HttpError(409, 'This payment is already void.');
      // Its allocations go first: the invoices it paid are open again.
      const released = await voidAllocations(db, { paymentId }, auth.user.id, `Payment voided: ${reason}`.slice(0, 500));
      for (const a of released) {
        const inv = (await findInvoice(db, a.invoiceId))!;
        const d = { allocationId: a.id, paymentId, amountCents: a.amountCents, invoice: invoiceNumber(inv.number), reason: 'Payment voided' };
        await insertInvoiceEvent(db, { invoiceId: a.invoiceId, kind: 'allocation_voided', actorId: auth.user.id, meta, details: d });
        await this.event(db, row, 'allocation_voided', auth, meta, d);
      }
      const result = (await voidMoneyRow(db, 'project_payments', id, paymentId, auth.user.id, reason))!;
      const details = { paymentId, amountCents: result.amountCents, reason, releasedCents: released.reduce((a, r) => a + r.amountCents, 0) };
      await this.event(db, row, 'payment_voided', auth, meta, details);
      await this.audit(db, auth, meta, 'project.payment_voided', row, details);
      await touchProject(db, id);
    });
    return this.reload(auth, id);
  }

  async setBudgets(auth: AuthContext, id: string, input: BudgetInput, meta: RequestMeta): Promise<ProjectDetailResponse> {
    await withTransaction(this.pool, async (db) => {
      const row = await this.lock(db, auth, id);
      const before = new Map((await listBudgets(db, id)).map((b) => [b.category, b.budgetCents]));
      const changes: Partial<Record<CostCategory, { from: number | null; to: number | null }>> = {};
      for (const b of input.budgets) {
        const from = before.get(b.category) ?? null;
        if (from === b.budgetCents) continue;
        await setBudget(db, id, b.category, b.budgetCents, auth.user.id);
        changes[b.category] = { from, to: b.budgetCents };
      }
      if (!Object.keys(changes).length) return;
      await this.event(db, row, 'budget_updated', auth, meta, { changes });
      await this.audit(db, auth, meta, 'project.budget_updated', row, { changes });
      await touchProject(db, id);
    });
    return this.reload(auth, id);
  }

  async recordCost(auth: AuthContext, id: string, input: CostInput, meta: RequestMeta): Promise<ProjectDetailResponse> {
    await withTransaction(this.pool, async (db) => {
      const row = await this.lock(db, auth, id);
      if (input.incurredOn > (await this.today(db))) throw invalid({ incurredOn: "A cost can't be incurred in the future." });
      if (input.vendorId && !(await findVendor(db, input.vendorId))) throw invalid({ vendorId: 'Choose a vendor.' });
      if (input.materialId && !(await findMaterial(db, id, input.materialId))) throw invalid({ materialId: "Choose one of this project's materials." });
      const costId = await insertCost(db, id, {
        category: input.category,
        incurredOn: input.incurredOn,
        vendorId: input.vendorId ?? null,
        materialId: input.materialId ?? null,
        description: input.description,
        reference: input.reference ?? null,
        amountCents: input.amountCents,
        recordedBy: auth.user.id,
      });
      const details = { costId, category: COST_CATEGORY_LABELS[input.category], description: input.description, amountCents: input.amountCents, incurredOn: input.incurredOn };
      await this.event(db, row, 'cost_recorded', auth, meta, details);
      await this.audit(db, auth, meta, 'project.cost_recorded', row, details);
      await touchProject(db, id);
    });
    return this.reload(auth, id);
  }

  async voidCost(auth: AuthContext, id: string, costId: string, reason: string, meta: RequestMeta): Promise<ProjectDetailResponse> {
    await withTransaction(this.pool, async (db) => {
      const row = await this.lock(db, auth, id);
      const result = await voidMoneyRow(db, 'project_costs', id, costId, auth.user.id, reason);
      if (!result) throw new HttpError(404, 'Cost not found.');
      if (result.alreadyVoid) throw new HttpError(409, 'This cost is already void.');
      const details = { costId, amountCents: result.amountCents, reason };
      await this.event(db, row, 'cost_voided', auth, meta, details);
      await this.audit(db, auth, meta, 'project.cost_voided', row, details);
      await touchProject(db, id);
    });
    return this.reload(auth, id);
  }

  // ---------------------------------------------------------------------------
  // Progress updates
  // ---------------------------------------------------------------------------

  async postUpdate(auth: AuthContext, id: string, input: UpdateInput, meta: RequestMeta): Promise<ProjectDetailResponse> {
    await withTransaction(this.pool, async (db) => {
      const row = await this.lock(db, auth, id);
      if (row.status === 'cancelled') this.assertOpen(row);
      if (input.occurredAt && new Date(input.occurredAt).getTime() > Date.now() + 5 * 60_000) throw invalid({ occurredAt: "An update can't be in the future." });
      const updateId = await insertUpdate(db, id, { kind: input.kind, body: input.body, occurredAt: input.occurredAt ?? null, authorId: auth.user.id, references: input.references });
      await this.event(db, row, 'update_posted', auth, meta, { updateId, kind: input.kind, references: input.references.length });
      await touchProject(db, id);
    });
    return this.reload(auth, id);
  }

  // ---------------------------------------------------------------------------
  // Profitability report
  // ---------------------------------------------------------------------------

  async report(q: { status: 'active' | 'completed' | 'all' }): Promise<ProjectReport> {
    const rows = await reportRows(this.pool, q.status);
    const out = rows.map((r) => {
      const p = profitability({ originalRevenueCents: Number(r.revenue), approvedChangeOrderSubtotals: [Number(r.approved_subtotal)], costs: [{ category: 'other', amountCents: Number(r.cost) }], budgets: [] });
      const revised = Number(r.contract) + Number(r.approved_total);
      return {
        project: { id: r.id, number: r.number, title: r.title, status: r.status, customer: { id: r.customer_id, number: r.customer_number, name: r.customer_name } },
        revisedContractCents: revised,
        revenueCents: p.revenueCents,
        costCents: p.costCents,
        grossProfitCents: p.grossProfitCents,
        marginBp: p.marginBp,
        paidCents: Number(r.paid),
        outstandingCents: revised - Number(r.paid),
      };
    });
    const sum = (k: 'revisedContractCents' | 'revenueCents' | 'costCents' | 'grossProfitCents' | 'paidCents' | 'outstandingCents') => out.reduce((a, r) => a + r[k], 0);
    const revenue = sum('revenueCents');
    const profit = sum('grossProfitCents');
    return {
      rows: out,
      totals: {
        count: out.length,
        revisedContractCents: sum('revisedContractCents'),
        revenueCents: revenue,
        costCents: sum('costCents'),
        grossProfitCents: profit,
        marginBp: revenue > 0 ? Math.round((profit * 10_000) / revenue) : null,
        paidCents: sum('paidCents'),
        outstandingCents: sum('outstandingCents'),
      },
    };
  }
}

