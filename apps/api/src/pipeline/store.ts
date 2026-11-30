import {
  formatAddress,
  weightedCents,
  type CustomerOpportunitySummary,
  type LostReason,
  type OpportunityActivity,
  type OpportunityActivityKind,
  type OpportunityDetail,
  type OpportunityListItem,
  type OpportunityStatus,
  type PipelineStage,
  type PipelineTotals,
} from '@velluto/shared';
import type { Queryable } from '../db/transaction.js';
import type { OpportunityListQuery } from './schemas.js';

// ---------------------------------------------------------------------------
// Stages
// ---------------------------------------------------------------------------

interface StageRow {
  id: string;
  name: string;
  position: number;
  probability: number;
  active: boolean;
  open_count: number;
  open_value: string;
}

const toStage = (r: StageRow): PipelineStage => ({
  id: r.id,
  name: r.name,
  position: r.position,
  probability: r.probability,
  active: r.active,
  openCount: r.open_count,
  openValueCents: Number(r.open_value),
});

const SELECT_STAGES = `
  SELECT st.id, st.name, st.position, st.probability, st.active,
         count(o.id)::int AS open_count, coalesce(sum(o.value_cents), 0) AS open_value
    FROM pipeline_stages st
    LEFT JOIN opportunities o ON o.stage_id = st.id AND o.status = 'open'`;

/** Active stages in order, then inactive ones (newest change first). */
export async function listStages(db: Queryable): Promise<PipelineStage[]> {
  const { rows } = await db.query<StageRow>(`${SELECT_STAGES} GROUP BY st.id ORDER BY st.active DESC, st.position, st.created_at`);
  return rows.map(toStage);
}

export async function findStage(db: Queryable, id: string, opts: { forUpdate?: boolean } = {}): Promise<PipelineStage | null> {
  if (opts.forUpdate) await db.query('SELECT 1 FROM pipeline_stages WHERE id = $1 FOR UPDATE', [id]);
  const { rows } = await db.query<StageRow>(`${SELECT_STAGES} WHERE st.id = $1 GROUP BY st.id`, [id]);
  return rows[0] ? toStage(rows[0]) : null;
}

/** The first active stage: where new opportunities start by default. */
export async function firstStage(db: Queryable): Promise<{ id: string; name: string } | null> {
  const { rows } = await db.query<{ id: string; name: string }>('SELECT id, name FROM pipeline_stages WHERE active ORDER BY position, created_at LIMIT 1');
  return rows[0] ?? null;
}

/** The last active stage: where an opportunity created already won is placed. */
export async function lastStage(db: Queryable): Promise<{ id: string; name: string } | null> {
  const { rows } = await db.query<{ id: string; name: string }>('SELECT id, name FROM pipeline_stages WHERE active ORDER BY position DESC, created_at DESC LIMIT 1');
  return rows[0] ?? null;
}

// ---------------------------------------------------------------------------
// Opportunities
// ---------------------------------------------------------------------------

export interface OpportunityRow {
  id: string;
  title: string;
  service: string | null;
  status: OpportunityStatus;
  stage_id: string;
  stage_name: string;
  stage_probability: number;
  value_cents: string | null;
  expected_close_on: string | null;
  customer_id: string;
  customer_number: number;
  customer_name: string;
  customer_company: string | null;
  property_id: string | null;
  p_line1: string | null;
  p_line2: string | null;
  p_city: string | null;
  p_state: string | null;
  p_postal: string | null;
  owner_user_id: string | null;
  owner_name: string | null;
  lead_id: string | null;
  lead_name: string | null;
  source_id: string | null;
  source_key: string | null;
  source_name: string | null;
  lost_reason: LostReason | null;
  outcome_note: string | null;
  closed_at: Date | null;
  created_by: string | null;
  created_by_name: string | null;
  created_at: Date;
  updated_at: Date;
}

const selectOpportunity = (extra = '') => `
  SELECT ${extra}o.id, o.title, o.service, o.status, o.stage_id, st.name AS stage_name, st.probability AS stage_probability,
         o.value_cents, to_char(o.expected_close_on, 'YYYY-MM-DD') AS expected_close_on,
         o.customer_id, c.number AS customer_number, c.name AS customer_name, c.company_name AS customer_company,
         o.property_id, p.address_line1 AS p_line1, p.address_line2 AS p_line2, p.city AS p_city, p.state AS p_state, p.postal_code AS p_postal,
         o.owner_user_id, u.full_name AS owner_name, o.lead_id, l.name AS lead_name,
         o.source_id, s.key AS source_key, s.name AS source_name,
         o.lost_reason, o.outcome_note, o.closed_at, o.created_by, cb.full_name AS created_by_name, o.created_at, o.updated_at
    FROM opportunities o
    JOIN pipeline_stages st ON st.id = o.stage_id
    JOIN customers c ON c.id = o.customer_id
    LEFT JOIN properties p ON p.id = o.property_id
    LEFT JOIN users u ON u.id = o.owner_user_id
    LEFT JOIN leads l ON l.id = o.lead_id
    LEFT JOIN lead_sources s ON s.id = o.source_id
    LEFT JOIN users cb ON cb.id = o.created_by`;

const valueOf = (r: Pick<OpportunityRow, 'value_cents'>) => (r.value_cents === null ? null : Number(r.value_cents));

export function toListItem(r: OpportunityRow): OpportunityListItem {
  return {
    id: r.id,
    title: r.title,
    service: r.service,
    status: r.status,
    stage: { id: r.stage_id, name: r.stage_name, probability: r.stage_probability },
    valueCents: valueOf(r),
    expectedCloseOn: r.expected_close_on,
    customer: { id: r.customer_id, number: r.customer_number, name: r.customer_name, companyName: r.customer_company },
    property: r.property_id
      ? { id: r.property_id, address: formatAddress({ addressLine1: r.p_line1 ?? '', addressLine2: r.p_line2, city: r.p_city ?? '', state: r.p_state ?? '', postalCode: r.p_postal }) }
      : null,
    owner: r.owner_user_id ? { id: r.owner_user_id, fullName: r.owner_name ?? '' } : null,
    lead: r.lead_id ? { id: r.lead_id, name: r.lead_name ?? '' } : null,
    closedAt: r.closed_at?.toISOString() ?? null,
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
  };
}

export function toDetail(r: OpportunityRow): OpportunityDetail {
  return {
    ...toListItem(r),
    source: r.source_id ? { id: r.source_id, key: r.source_key ?? '', name: r.source_name ?? '' } : null,
    lostReason: r.lost_reason,
    outcomeNote: r.outcome_note,
    createdBy: r.created_by ? { id: r.created_by, fullName: r.created_by_name ?? '' } : null,
  };
}

export async function findOpportunity(db: Queryable, id: string, opts: { forUpdate?: boolean } = {}): Promise<OpportunityRow | null> {
  const { rows } = await db.query<OpportunityRow>(`${selectOpportunity()} WHERE o.id = $1${opts.forUpdate ? ' FOR UPDATE OF o' : ''}`, [id]);
  return rows[0] ?? null;
}

export interface NewOpportunity {
  customerId: string;
  propertyId: string | null;
  leadId: string | null;
  title: string;
  service: string | null;
  stageId: string;
  status: OpportunityStatus;
  valueCents: number | null;
  expectedCloseOn: string | null;
  ownerUserId: string | null;
  sourceId: string | null;
  createdBy: string;
}

export async function insertOpportunity(db: Queryable, o: NewOpportunity): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO opportunities (customer_id, property_id, lead_id, title, service, stage_id, status, value_cents, expected_close_on,
                                owner_user_id, source_id, created_by, closed_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, CASE WHEN $7 = 'open' THEN NULL ELSE now() END)
     RETURNING id`,
    [o.customerId, o.propertyId, o.leadId, o.title, o.service, o.stageId, o.status, o.valueCents, o.expectedCloseOn, o.ownerUserId, o.sourceId, o.createdBy],
  );
  return rows[0]!.id;
}

export const OPPORTUNITY_COLUMNS = {
  title: 'title',
  service: 'service',
  propertyId: 'property_id',
  stageId: 'stage_id',
  status: 'status',
  valueCents: 'value_cents',
  expectedCloseOn: 'expected_close_on',
  ownerUserId: 'owner_user_id',
  lostReason: 'lost_reason',
  outcomeNote: 'outcome_note',
  closedAt: 'closed_at',
} as const;
export type OpportunityField = keyof typeof OPPORTUNITY_COLUMNS;

export async function updateOpportunity(db: Queryable, id: string, fields: Partial<Record<OpportunityField, unknown>>): Promise<void> {
  const keys = Object.keys(fields) as OpportunityField[];
  if (!keys.length) return;
  const sets = keys.map((k, i) => `${OPPORTUNITY_COLUMNS[k]} = $${i + 2}`);
  await db.query(`UPDATE opportunities SET ${sets.join(', ')}, updated_at = now() WHERE id = $1`, [id, ...keys.map((k) => fields[k])]);
}

export async function touchOpportunity(db: Queryable, id: string): Promise<void> {
  await db.query('UPDATE opportunities SET updated_at = now() WHERE id = $1', [id]);
}

export async function insertOpportunityActivity(
  db: Queryable,
  a: { opportunityId: string; kind: OpportunityActivityKind; body?: string | null; authorId: string | null; details?: Record<string, unknown>; occurredAt?: string },
): Promise<void> {
  await db.query(
    `INSERT INTO opportunity_activities (opportunity_id, kind, body, author_user_id, details, occurred_at)
     VALUES ($1, $2, $3, $4, $5, coalesce($6::timestamptz, now()))`,
    [a.opportunityId, a.kind, a.body ?? null, a.authorId, JSON.stringify(a.details ?? {}), a.occurredAt ?? null],
  );
}

export async function listOpportunityActivities(db: Queryable, opportunityId: string): Promise<OpportunityActivity[]> {
  const { rows } = await db.query<{
    id: string;
    occurred_at: Date;
    kind: OpportunityActivityKind;
    body: string | null;
    author_user_id: string | null;
    author_name: string | null;
    details: Record<string, unknown>;
  }>(
    `SELECT a.id::text, a.occurred_at, a.kind, a.body, a.author_user_id, u.full_name AS author_name, a.details
       FROM opportunity_activities a LEFT JOIN users u ON u.id = a.author_user_id
      WHERE a.opportunity_id = $1
      ORDER BY a.occurred_at DESC, a.id DESC`,
    [opportunityId],
  );
  return rows.map((r) => ({
    id: r.id,
    occurredAt: r.occurred_at.toISOString(),
    kind: r.kind,
    body: r.body,
    author: r.author_user_id ? { id: r.author_user_id, fullName: r.author_name ?? '' } : null,
    details: r.details,
  }));
}

/** SQL for today's date in the business time zone. */
const today = (tzParam: string) => `(now() AT TIME ZONE ${tzParam})::date`;

/** Builds the WHERE clause for list and totals queries. */
function listFilters(q: Partial<OpportunityListQuery>, ctx: { userId: string; timeZone: string }, p: (v: unknown) => string): string[] {
  const filters: string[] = [];
  if (q.status === 'closed') filters.push(`o.status <> 'open'`);
  else if (q.status && q.status !== 'all') filters.push(`o.status = ${p(q.status)}`);
  if (q.stage) filters.push(`o.stage_id = ${p(q.stage)}`);
  if (q.owner === 'me') filters.push(`o.owner_user_id = ${p(ctx.userId)}`);
  else if (q.owner === 'unassigned') filters.push('o.owner_user_id IS NULL');
  else if (q.owner) filters.push(`o.owner_user_id = ${p(q.owner)}`);
  if (q.customer) filters.push(`o.customer_id = ${p(q.customer)}`);
  if (q.closing) {
    const t = today(p(ctx.timeZone));
    if (q.closing === 'overdue') filters.push(`o.status = 'open' AND o.expected_close_on < ${t}`);
    else if (q.closing === 'this_month') filters.push(`o.expected_close_on >= date_trunc('month', ${t})::date AND o.expected_close_on < (date_trunc('month', ${t}) + interval '1 month')::date`);
    else filters.push(`o.expected_close_on BETWEEN ${t} AND ${t} + 30`);
  }
  if (q.q) {
    const like = p(`%${q.q.replace(/[\\%_]/g, '\\$&')}%`);
    const alternatives = [`o.title ILIKE ${like}`, `o.service ILIKE ${like}`, `c.name ILIKE ${like}`, `c.company_name ILIKE ${like}`];
    const number = /^c?-?\s*(\d{1,9})$/i.exec(q.q)?.[1];
    if (number) alternatives.push(`c.number = ${p(Number(number))}`);
    filters.push(`(${alternatives.join(' OR ')})`);
  }
  return filters;
}

const ORDER: Record<OpportunityListQuery['sort'], string> = {
  close_date: 'o.expected_close_on ASC NULLS LAST, o.created_at',
  value: 'o.value_cents DESC NULLS LAST, o.created_at',
  recent: 'o.created_at DESC',
  updated: 'o.updated_at DESC',
};

const TOTALS_SQL = `count(*)::int AS count, coalesce(sum(o.value_cents), 0) AS value,
  coalesce(sum(round(o.value_cents * st.probability / 100.0)) FILTER (WHERE o.status = 'open'), 0) AS weighted`;
const toTotals = (r: { count: number; value: string; weighted: string }): PipelineTotals => ({ count: r.count, valueCents: Number(r.value), weightedCents: Number(r.weighted) });

export async function listOpportunities(
  db: Queryable,
  q: OpportunityListQuery,
  ctx: { userId: string; timeZone: string },
): Promise<{ items: OpportunityListItem[]; total: number; totals: PipelineTotals }> {
  const params: unknown[] = [];
  const p = (v: unknown) => {
    params.push(v);
    return `$${params.length}`;
  };
  const filters = listFilters(q, ctx, p);
  const where = filters.length ? `WHERE ${filters.join(' AND ')}` : '';
  const { rows: totalRows } = await db.query<{ count: number; value: string; weighted: string }>(
    `SELECT ${TOTALS_SQL} FROM opportunities o JOIN pipeline_stages st ON st.id = o.stage_id JOIN customers c ON c.id = o.customer_id ${where}`,
    params,
  );
  const totals = toTotals(totalRows[0]!);
  const { rows } = await db.query<OpportunityRow>(`${selectOpportunity()} ${where} ORDER BY ${ORDER[q.sort]}, o.id LIMIT ${p(q.limit)} OFFSET ${p(q.offset)}`, params);
  return { items: rows.map(toListItem), total: totals.count, totals };
}

/** Every open opportunity (optionally one owner's), for the board. */
export async function openOpportunities(db: Queryable, ownerId: string | null): Promise<OpportunityRow[]> {
  const { rows } = await db.query<OpportunityRow>(
    `${selectOpportunity()} WHERE o.status = 'open' AND ($1::uuid IS NULL OR o.owner_user_id = $1)
      ORDER BY o.expected_close_on ASC NULLS LAST, o.created_at, o.id LIMIT 2000`,
    [ownerId],
  );
  return rows;
}

export function totalsOf(rows: OpportunityRow[]): PipelineTotals {
  return rows.reduce(
    (t, r) => ({ count: t.count + 1, valueCents: t.valueCents + (valueOf(r) ?? 0), weightedCents: t.weightedCents + weightedCents(valueOf(r), r.stage_probability) }),
    { count: 0, valueCents: 0, weightedCents: 0 },
  );
}

export async function pipelineSummary(db: Queryable, ctx: { userId: string; timeZone: string }) {
  const { rows } = await db.query<{
    count: number;
    value: string;
    weighted: string;
    month_count: number;
    month_value: string;
    overdue: number;
    mine: number;
  }>(
    `WITH t AS (SELECT ${today('$1')} AS d)
     SELECT ${TOTALS_SQL},
            count(*) FILTER (WHERE o.expected_close_on >= date_trunc('month', t.d)::date AND o.expected_close_on < (date_trunc('month', t.d) + interval '1 month')::date)::int AS month_count,
            coalesce(sum(o.value_cents) FILTER (WHERE o.expected_close_on >= date_trunc('month', t.d)::date AND o.expected_close_on < (date_trunc('month', t.d) + interval '1 month')::date), 0) AS month_value,
            count(*) FILTER (WHERE o.expected_close_on < t.d)::int AS overdue,
            count(*) FILTER (WHERE o.owner_user_id = $2)::int AS mine
       FROM opportunities o JOIN pipeline_stages st ON st.id = o.stage_id CROSS JOIN t
      WHERE o.status = 'open'`,
    [ctx.timeZone, ctx.userId],
  );
  const r = rows[0]!;
  return { ...toTotals(r), closingThisMonth: { count: r.month_count, valueCents: Number(r.month_value) }, overdue: r.overdue, mine: r.mine };
}

export async function customerOpportunities(db: Queryable, customerId: string): Promise<CustomerOpportunitySummary[]> {
  const { rows } = await db.query<{
    id: string;
    title: string;
    status: OpportunityStatus;
    stage_name: string;
    value_cents: string | null;
    expected_close_on: string | null;
  }>(
    `SELECT o.id, o.title, o.status, st.name AS stage_name, o.value_cents, to_char(o.expected_close_on, 'YYYY-MM-DD') AS expected_close_on
       FROM opportunities o JOIN pipeline_stages st ON st.id = o.stage_id
      WHERE o.customer_id = $1
      ORDER BY (o.status = 'open') DESC, coalesce(o.closed_at, o.created_at) DESC`,
    [customerId],
  );
  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    status: r.status,
    stageName: r.stage_name,
    valueCents: r.value_cents === null ? null : Number(r.value_cents),
    expectedCloseOn: r.expected_close_on,
  }));
}
