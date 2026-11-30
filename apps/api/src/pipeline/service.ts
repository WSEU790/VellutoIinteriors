import type pg from 'pg';
import {
  hasPermission,
  ROLES,
  type LeadStatus,
  type LostReason,
  type OpportunityDetailResponse,
  type OpportunityListResponse,
  type OpportunityStatus,
  type PipelineBoard,
  type PipelineResults,
  type PipelineStage,
  type PipelineSummary,
} from '@velluto/shared';
import { withTransaction } from '../db/transaction.js';
import { recordAudit } from '../identity/audit.js';
import type { AuthContext, RequestMeta } from '../identity/service.js';
import { findCustomer, findProperty, propertyAddress } from '../customers/store.js';
import { findLead, insertActivity, listAssignees, updateLead, type UpdatableField } from '../leads/store.js';
import { HttpError } from '../middleware/errors.js';
import { opportunityEstimates } from '../estimates/store.js';
import { projectRefsWhere } from '../projects/store.js';
import type { ConversionOpportunityInput, OpportunityCreateInput, OpportunityListQuery, OpportunityUpdateInput } from './schemas.js';
import {
  findOpportunity,
  findStage,
  firstStage,
  insertOpportunity,
  insertOpportunityActivity,
  lastStage,
  listOpportunities,
  listOpportunityActivities,
  listStages,
  openOpportunities,
  pipelineSummary,
  toDetail,
  toListItem,
  totalsOf,
  touchOpportunity,
  updateOpportunity,
  type OpportunityField,
  type OpportunityRow,
} from './store.js';

/** Roles whose members can own opportunities. */
export const OPPORTUNITY_OWNER_ROLES = ROLES.filter((r) => hasPermission(r, 'pipeline:write'));

const REVIEW = 'Please review the highlighted fields.';
const invalid = (fieldErrors: Record<string, string>) => new HttpError(422, REVIEW, fieldErrors);
const isUniqueViolation = (err: unknown, constraint: string) =>
  typeof err === 'object' && err !== null && (err as { code?: unknown }).code === '23505' && (err as { constraint?: unknown }).constraint === constraint;

type Db = pg.PoolClient;
type Actor = { id: string; email: string };
const actorOf = (auth: AuthContext): Actor => ({ id: auth.user.id, email: auth.user.email });

/** Stages, opportunities and pipeline reports. See docs/PIPELINE.md. */
export class PipelineService {
  constructor(
    private readonly pool: pg.Pool,
    private readonly options: { timeZone: string },
  ) {}

  // ---------------------------------------------------------------------------
  // Stages
  // ---------------------------------------------------------------------------

  stages(): Promise<PipelineStage[]> {
    return listStages(this.pool);
  }

  async createStage(auth: AuthContext, input: { name: string; probability: number }, meta: RequestMeta): Promise<PipelineStage> {
    try {
      return await withTransaction(this.pool, async (db) => {
        const { rows } = await db.query<{ id: string }>(
          `INSERT INTO pipeline_stages (name, probability, position)
           VALUES ($1, $2, (SELECT coalesce(max(position), 0) + 10 FROM pipeline_stages WHERE active))
           RETURNING id`,
          [input.name, input.probability],
        );
        await recordAudit(db, { action: 'pipeline.stage_created', actor: actorOf(auth), ...meta, details: { stageId: rows[0]!.id, ...input } });
        return (await findStage(db, rows[0]!.id))!;
      });
    } catch (err) {
      if (isUniqueViolation(err, 'pipeline_stages_active_name')) throw invalid({ name: 'Another active stage already has this name.' });
      throw err;
    }
  }

  async updateStage(auth: AuthContext, id: string, patch: { name?: string; probability?: number; active?: boolean }, meta: RequestMeta): Promise<PipelineStage> {
    try {
      return await withTransaction(this.pool, async (db) => {
        // Lock every stage: deactivation checks "at least one active stage" across them.
        await db.query('SELECT 1 FROM pipeline_stages ORDER BY id FOR UPDATE');
        const stage = await findStage(db, id);
        if (!stage) throw new HttpError(404, 'Stage not found.');
        const changes: Record<string, { from: unknown; to: unknown }> = {};
        const sets: string[] = [];
        const params: unknown[] = [id];
        const set = (column: string, value: unknown) => {
          params.push(value);
          sets.push(`${column} = $${params.length}`);
        };
        if (patch.name !== undefined && patch.name !== stage.name) {
          set('name', patch.name);
          changes.name = { from: stage.name, to: patch.name };
        }
        if (patch.probability !== undefined && patch.probability !== stage.probability) {
          set('probability', patch.probability);
          changes.probability = { from: stage.probability, to: patch.probability };
        }
        if (patch.active !== undefined && patch.active !== stage.active) {
          if (!patch.active) {
            if (stage.openCount > 0) {
              throw new HttpError(409, `Move the ${stage.openCount} open ${stage.openCount === 1 ? 'opportunity' : 'opportunities'} out of "${stage.name}" first.`);
            }
            const { rows } = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM pipeline_stages WHERE active');
            if (rows[0]!.n <= 1) throw new HttpError(409, 'Keep at least one active stage.');
          } else {
            // A reactivated stage goes to the end of the pipeline.
            sets.push('position = (SELECT coalesce(max(position), 0) + 10 FROM pipeline_stages WHERE active)');
          }
          set('active', patch.active);
          changes.active = { from: stage.active, to: patch.active };
        }
        if (!sets.length) return stage;
        await db.query(`UPDATE pipeline_stages SET ${sets.join(', ')}, updated_at = now() WHERE id = $1`, params);
        await recordAudit(db, { action: 'pipeline.stage_updated', actor: actorOf(auth), ...meta, details: { stageId: id, name: stage.name, changes } });
        return (await findStage(db, id))!;
      });
    } catch (err) {
      if (isUniqueViolation(err, 'pipeline_stages_active_name')) throw invalid({ name: 'Another active stage already has this name.' });
      throw err;
    }
  }

  /** `stageIds` must list every active stage exactly once, in the new order. */
  async reorderStages(auth: AuthContext, stageIds: string[], meta: RequestMeta): Promise<PipelineStage[]> {
    return withTransaction(this.pool, async (db) => {
      const { rows } = await db.query<{ id: string }>('SELECT id FROM pipeline_stages WHERE active ORDER BY id FOR UPDATE');
      const active = new Set(rows.map((r) => r.id));
      if (stageIds.length !== active.size || new Set(stageIds).size !== stageIds.length || !stageIds.every((s) => active.has(s))) {
        throw invalid({ stageIds: 'List every active stage exactly once. Reload the page and try again.' });
      }
      await db.query(
        `UPDATE pipeline_stages s SET position = o.ord * 10, updated_at = now()
           FROM unnest($1::uuid[]) WITH ORDINALITY AS o(id, ord) WHERE s.id = o.id`,
        [stageIds],
      );
      await recordAudit(db, { action: 'pipeline.stages_reordered', actor: actorOf(auth), ...meta, details: { stageIds } });
      return listStages(db);
    });
  }

  // ---------------------------------------------------------------------------
  // Reading
  // ---------------------------------------------------------------------------

  list(q: OpportunityListQuery, auth: AuthContext): Promise<OpportunityListResponse> {
    return listOpportunities(this.pool, q, { userId: auth.user.id, timeZone: this.options.timeZone });
  }

  async board(q: { owner?: string }, auth: AuthContext): Promise<PipelineBoard> {
    const ownerId = q.owner === 'me' ? auth.user.id : (q.owner ?? null);
    const [stages, rows] = await Promise.all([listStages(this.pool), openOpportunities(this.pool, ownerId)]);
    // Active stages, plus any inactive one that still holds open work.
    const columns = stages
      .filter((s) => s.active || rows.some((r) => r.stage_id === s.id))
      .map((stage) => {
        const inStage = rows.filter((r) => r.stage_id === stage.id);
        return { stage, items: inStage.map(toListItem), ...totalsOf(inStage) };
      });
    return { columns, totals: totalsOf(rows) };
  }

  async summary(auth: AuthContext): Promise<PipelineSummary> {
    return pipelineSummary(this.pool, { userId: auth.user.id, timeZone: this.options.timeZone });
  }

  async results(range: { from?: string; to?: string }): Promise<PipelineResults> {
    const tz = this.options.timeZone;
    const { rows: dates } = await this.pool.query<{ from: string; to: string }>(
      `SELECT to_char(coalesce($1::date, coalesce($2::date, (now() AT TIME ZONE $3)::date) - 89), 'YYYY-MM-DD') AS "from",
              to_char(coalesce($2::date, (now() AT TIME ZONE $3)::date), 'YYYY-MM-DD') AS "to"`,
      [range.from ?? null, range.to ?? null, tz],
    );
    const { from, to } = dates[0]!;
    if (from > to) throw invalid({ from: 'The start date is after the end date.' });
    const closedIn = `o.status <> 'open' AND o.closed_at >= ($1::date)::timestamp AT TIME ZONE $3 AND o.closed_at < ($2::date + 1)::timestamp AT TIME ZONE $3`;
    const params = [from, to, tz];

    const { rows: totals } = await this.pool.query<{ won: number; won_value: string; lost: number; lost_value: string; avg_days: string | null }>(
      `SELECT count(*) FILTER (WHERE o.status = 'won')::int AS won,
              coalesce(sum(o.value_cents) FILTER (WHERE o.status = 'won'), 0) AS won_value,
              count(*) FILTER (WHERE o.status = 'lost')::int AS lost,
              coalesce(sum(o.value_cents) FILTER (WHERE o.status = 'lost'), 0) AS lost_value,
              avg(extract(epoch FROM o.closed_at - o.created_at) / 86400) FILTER (WHERE o.status = 'won') AS avg_days
         FROM opportunities o WHERE ${closedIn}`,
      params,
    );
    const { rows: reasons } = await this.pool.query<{ reason: LostReason; count: number; value: string }>(
      `SELECT o.lost_reason AS reason, count(*)::int AS count, coalesce(sum(o.value_cents), 0) AS value
         FROM opportunities o WHERE ${closedIn} AND o.status = 'lost'
        GROUP BY o.lost_reason ORDER BY count(*) DESC, o.lost_reason`,
      params,
    );
    const { rows: byStage } = await this.pool.query<{ id: string; name: string; won: number; lost: number }>(
      `SELECT st.id, st.name, count(*) FILTER (WHERE o.status = 'won')::int AS won, count(*) FILTER (WHERE o.status = 'lost')::int AS lost
         FROM opportunities o JOIN pipeline_stages st ON st.id = o.stage_id
        WHERE ${closedIn}
        GROUP BY st.id ORDER BY st.active DESC, st.position`,
      params,
    );
    const t = totals[0]!;
    const decided = t.won + t.lost;
    return {
      from,
      to,
      won: { count: t.won, valueCents: Number(t.won_value) },
      lost: { count: t.lost, valueCents: Number(t.lost_value) },
      winRate: decided ? t.won / decided : null,
      averageDaysToWin: t.avg_days === null ? null : Math.round(Number(t.avg_days) * 10) / 10,
      lostByReason: reasons.map((r) => ({ reason: r.reason, count: r.count, valueCents: Number(r.value) })),
      byStage: byStage.map((r) => ({ stage: { id: r.id, name: r.name }, won: r.won, lost: r.lost })),
    };
  }

  owners() {
    return listAssignees(this.pool, OPPORTUNITY_OWNER_ROLES);
  }

  async get(id: string): Promise<OpportunityDetailResponse> {
    const row = await findOpportunity(this.pool, id);
    if (!row) throw new HttpError(404, 'Opportunity not found.');
    const [activities, estimates, projects] = await Promise.all([
      listOpportunityActivities(this.pool, id),
      opportunityEstimates(this.pool, id, this.options.timeZone),
      projectRefsWhere(this.pool, 'opportunity_id', id),
    ]);
    return { opportunity: toDetail(row), activities, estimates, projects };
  }

  // ---------------------------------------------------------------------------
  // Changing
  // ---------------------------------------------------------------------------

  async create(auth: AuthContext, input: OpportunityCreateInput): Promise<OpportunityDetailResponse> {
    const id = await withTransaction(this.pool, (db) => this.createIn(db, auth, input));
    return this.get(id);
  }

  /**
   * Creates an opportunity inside an existing transaction (also used by
   * lead conversion). Defaults come from the lead, when there is one.
   */
  async createIn(
    db: Db,
    auth: AuthContext,
    input: (OpportunityCreateInput | (ConversionOpportunityInput & { customerId: string; leadId?: string })) & { propertyId?: string | null },
  ): Promise<string> {
    const customer = await findCustomer(db, input.customerId, { forUpdate: true });
    if (!customer) throw invalid({ customerId: 'Choose a customer.' });
    if (customer.status === 'archived') throw invalid({ customerId: 'That customer is archived. Restore them first.' });
    if (input.propertyId) await this.checkProperty(db, customer.id, input.propertyId);

    let status: OpportunityStatus = 'open';
    let lead: Awaited<ReturnType<typeof findLead>> = null;
    if (input.leadId) {
      lead = await findLead(db, input.leadId, { forUpdate: true });
      if (!lead) throw invalid({ leadId: 'Choose a lead.' });
      if (lead.customer_id !== customer.id) throw invalid({ leadId: 'Convert the lead to this customer first.' });
      if (lead.opportunity_id) throw new HttpError(409, 'This lead is already in the pipeline.');
      if (lead.status === 'lost' || lead.status === 'archived') {
        throw invalid({ leadId: `This lead is ${lead.status}. Reopen it before adding it to the pipeline.` });
      }
      // A lead that is already won becomes a won opportunity.
      if (lead.status === 'won') status = 'won';
    }

    let stageId = input.stageId;
    if (stageId) {
      const stage = await findStage(db, stageId);
      if (!stage || !stage.active) throw invalid({ stageId: 'Choose an active stage.' });
    } else {
      const stage = status === 'won' ? await lastStage(db) : await firstStage(db);
      if (!stage) throw new HttpError(409, 'The pipeline has no active stages. Ask an owner to add one in Settings.');
      stageId = stage.id;
    }

    let ownerUserId: string | null;
    if (input.ownerUserId !== undefined) {
      ownerUserId = input.ownerUserId;
      if (ownerUserId) await this.checkOwner(db, ownerUserId);
    } else {
      const leadOwnerOk = lead?.owner_user_id ? (await listAssignees(db, OPPORTUNITY_OWNER_ROLES, lead.owner_user_id)).length > 0 : false;
      ownerUserId = leadOwnerOk ? lead!.owner_user_id : auth.user.id;
    }

    const leadValue = lead?.estimated_value_cents === null || lead?.estimated_value_cents === undefined ? null : Number(lead.estimated_value_cents);
    const valueCents = input.valueCents !== undefined ? input.valueCents : leadValue;
    const id = await insertOpportunity(db, {
      customerId: customer.id,
      propertyId: input.propertyId ?? lead?.property_id ?? null,
      leadId: lead?.id ?? null,
      title: input.title,
      service: input.service !== undefined ? input.service : (lead?.renovation_type ?? null),
      stageId,
      status,
      valueCents,
      expectedCloseOn: input.expectedCloseOn ?? null,
      ownerUserId,
      sourceId: lead?.source_id ?? customer.source_id,
      createdBy: auth.user.id,
    });
    await insertOpportunityActivity(db, {
      opportunityId: id,
      kind: 'created',
      authorId: auth.user.id,
      details: { via: lead ? 'lead' : 'staff', ...(lead ? { leadId: lead.id } : {}), ...(status === 'won' ? { status } : {}) },
    });
    if (input.note) await insertOpportunityActivity(db, { opportunityId: id, kind: 'note', body: input.note, authorId: auth.user.id });
    // A won lead takes the opportunity's value, as when an opportunity is won later.
    if (status === 'won' && lead) await this.syncLead(db, auth, { id, lead_id: lead.id }, 'won', { valueCents });
    return id;
  }

  async update(auth: AuthContext, id: string, patch: OpportunityUpdateInput): Promise<OpportunityDetailResponse> {
    await withTransaction(this.pool, (db) => this.updateIn(db, auth, id, patch));
    return this.get(id);
  }

  /**
   * Applies an update inside an existing transaction (also used when an
   * estimate is issued or accepted), with its timeline entries and the
   * lead following the outcome.
   */
  async updateIn(db: Db, auth: AuthContext, id: string, patch: OpportunityUpdateInput): Promise<void> {
    {
      const row = await findOpportunity(db, id, { forUpdate: true });
      if (!row) throw new HttpError(404, 'Opportunity not found.');
      const fields: Partial<Record<OpportunityField, unknown>> = {};
      const changes: Record<string, { from: unknown; to: unknown }> = {};
      const activities: { kind: 'stage_changed' | 'assigned' | 'won' | 'lost' | 'reopened' | 'updated'; details: Record<string, unknown> }[] = [];
      const currentValue = row.value_cents === null ? null : Number(row.value_cents);
      const value = patch.valueCents !== undefined ? patch.valueCents : currentValue;

      // Outcome: won, lost (with a reason) or reopened.
      const status = patch.status ?? row.status;
      if (status !== row.status) {
        fields.status = status;
        if (status === 'open') {
          fields.closedAt = null;
          fields.lostReason = null;
          activities.push({ kind: 'reopened', details: { from: row.status } });
        } else {
          fields.closedAt = new Date();
          if (status === 'lost') {
            const reason = patch.lostReason;
            if (!reason) throw invalid({ lostReason: 'Choose why it was lost.' });
            fields.lostReason = reason;
            activities.push({ kind: 'lost', details: { reason, stage: row.stage_name, valueCents: value } });
          } else {
            fields.lostReason = null;
            activities.push({ kind: 'won', details: { stage: row.stage_name, valueCents: value } });
          }
        }
      } else if (patch.lostReason !== undefined && patch.lostReason !== row.lost_reason) {
        if (row.status !== 'lost') throw invalid({ lostReason: 'Only a lost opportunity has a loss reason.' });
        fields.lostReason = patch.lostReason;
        changes.lostReason = { from: row.lost_reason, to: patch.lostReason };
      }

      // Stage: only while open.
      if (patch.stageId !== undefined && patch.stageId !== row.stage_id) {
        if (status !== 'open') throw invalid({ stageId: 'Reopen the opportunity to move it to another stage.' });
        const stage = await findStage(db, patch.stageId);
        if (!stage || !stage.active) throw invalid({ stageId: 'Choose an active stage.' });
        fields.stageId = stage.id;
        activities.push({ kind: 'stage_changed', details: { from: { id: row.stage_id, name: row.stage_name }, to: { id: stage.id, name: stage.name } } });
      }

      // Owner.
      if (patch.ownerUserId !== undefined && patch.ownerUserId !== row.owner_user_id) {
        const to = patch.ownerUserId ? await this.checkOwner(db, patch.ownerUserId) : null;
        fields.ownerUserId = patch.ownerUserId;
        activities.push({ kind: 'assigned', details: { from: row.owner_name ? { id: row.owner_user_id, fullName: row.owner_name } : null, to: to ? { id: to.id, fullName: to.fullName } : null } });
      }

      // Property: one of the customer's own.
      if (patch.propertyId !== undefined && patch.propertyId !== row.property_id) {
        const property = patch.propertyId ? await this.checkProperty(db, row.customer_id, patch.propertyId) : null;
        fields.propertyId = patch.propertyId;
        changes.property = { from: row.property_id ? toListItem(row).property!.address : null, to: property ? propertyAddress(property) : null };
      }

      // Plain fields.
      const current: Partial<Record<OpportunityField, unknown>> = {
        title: row.title,
        service: row.service,
        valueCents: currentValue,
        expectedCloseOn: row.expected_close_on,
        outcomeNote: row.outcome_note,
      };
      for (const field of Object.keys(current) as OpportunityField[]) {
        const next = (patch as Record<string, unknown>)[field];
        if (next === undefined || next === current[field]) continue;
        fields[field] = next;
        // A note or final value given while winning or losing belongs to that entry.
        if (field === 'outcomeNote' && status !== row.status) continue;
        if (field === 'valueCents' && status !== row.status && status !== 'open') {
          const outcome = activities.find((a) => a.kind === 'won' || a.kind === 'lost');
          if (outcome) outcome.details.previousValueCents = current[field];
          continue;
        }
        changes[field] = { from: current[field], to: next };
      }
      if (fields.outcomeNote !== undefined && status !== row.status && activities.length) {
        const outcome = activities.find((a) => a.kind === 'won' || a.kind === 'lost');
        if (outcome) outcome.details.note = fields.outcomeNote;
      }

      if (!Object.keys(fields).length) return;
      await updateOpportunity(db, id, fields);
      if (Object.keys(changes).length) activities.push({ kind: 'updated', details: { changes } });
      for (const a of activities) await insertOpportunityActivity(db, { opportunityId: id, kind: a.kind, authorId: auth.user.id, details: a.details });

      // The lead follows the outcome, and a won lead follows the value.
      if (status !== row.status) await this.syncLead(db, auth, row, status, { valueCents: value, lostReason: fields.lostReason as LostReason | undefined });
      else if (status === 'won' && 'valueCents' in fields) await this.syncLead(db, auth, row, 'won', { valueCents: value });
    }
  }

  async logActivity(auth: AuthContext, id: string, input: { kind: 'note' | 'call' | 'email' | 'meeting'; body: string; occurredAt?: string }) {
    if (input.occurredAt && new Date(input.occurredAt).getTime() > Date.now() + 5 * 60_000) {
      throw invalid({ occurredAt: "Activities can't be in the future." });
    }
    await withTransaction(this.pool, async (db) => {
      const row = await findOpportunity(db, id, { forUpdate: true });
      if (!row) throw new HttpError(404, 'Opportunity not found.');
      await insertOpportunityActivity(db, { opportunityId: id, kind: input.kind, body: input.body, authorId: auth.user.id, occurredAt: input.occurredAt });
      await touchOpportunity(db, id);
    });
    return this.get(id);
  }

  // ---------------------------------------------------------------------------

  /**
   * Keeps a linked lead in step with its opportunity: won and lost carry
   * over (with the value or reason); reopening restores the lead's earlier
   * status. Entries are marked `via: pipeline` so the customer history can
   * leave them out.
   */
  private async syncLead(
    db: Db,
    auth: AuthContext,
    opp: Pick<OpportunityRow, 'id' | 'lead_id'>,
    outcome: OpportunityStatus,
    extras: { valueCents?: number | null; lostReason?: LostReason },
  ) {
    if (!opp.lead_id) return;
    const lead = await findLead(db, opp.lead_id, { forUpdate: true });
    if (!lead) return;
    let target: LeadStatus;
    if (outcome === 'open') {
      const { rows } = await db.query<{ from: LeadStatus }>(
        `SELECT details->>'from' AS "from" FROM lead_activities
          WHERE lead_id = $1 AND kind = 'status_changed' AND details->>'opportunityId' = $2 AND details->>'to' = $3
          ORDER BY id DESC LIMIT 1`,
        [lead.id, opp.id, lead.status],
      );
      const previous = rows[0]?.from;
      target = previous && previous !== 'won' && previous !== 'lost' && previous !== 'archived' ? previous : 'estimate_sent';
    } else target = outcome;

    const fields: Partial<Record<UpdatableField, unknown>> = {};
    const via = { via: 'pipeline', opportunityId: opp.id };
    if (target !== lead.status) {
      fields.status = target;
      fields.lostReason = target === 'lost' ? (extras.lostReason ?? 'other') : null;
    } else if (target === 'lost' && extras.lostReason && extras.lostReason !== lead.lost_reason) {
      fields.lostReason = extras.lostReason;
    }
    const leadValue = lead.estimated_value_cents === null ? null : Number(lead.estimated_value_cents);
    const valueChange = target === 'won' && extras.valueCents !== undefined && extras.valueCents !== null && extras.valueCents !== leadValue;
    if (valueChange) fields.estimatedValueCents = extras.valueCents;
    if (!Object.keys(fields).length) return;

    await updateLead(db, lead.id, fields);
    if (fields.status) {
      const reason = target === 'lost' ? { lostReason: fields.lostReason } : {};
      await insertActivity(db, { leadId: lead.id, kind: 'status_changed', authorId: auth.user.id, details: { from: lead.status, to: target, ...reason, ...via } });
    }
    if (valueChange) {
      await insertActivity(db, {
        leadId: lead.id,
        kind: 'updated',
        authorId: auth.user.id,
        details: { changes: { estimatedValueCents: { from: leadValue, to: extras.valueCents } }, ...via },
      });
    }
  }

  private async checkOwner(db: Db, userId: string) {
    const [person] = await listAssignees(db, OPPORTUNITY_OWNER_ROLES, userId);
    if (!person) throw invalid({ ownerUserId: 'Choose someone who can work the pipeline.' });
    return person;
  }

  private async checkProperty(db: Db, customerId: string, propertyId: string) {
    const property = await findProperty(db, propertyId);
    if (!property || property.customer_id !== customerId || property.archived) throw invalid({ propertyId: "Choose one of this customer's properties." });
    return property;
  }
}
