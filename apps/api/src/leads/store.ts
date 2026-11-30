import {
  LEAD_STATUSES,
  OPEN_LEAD_STATUSES,
  type Attribution,
  type LeadActivity,
  type LeadActivityKind,
  type LeadAttachmentInfo,
  type LeadDetail,
  type LeadListItem,
  type LeadStatus,
  type LeadSummary,
  type LostReason,
} from '@velluto/shared';
import { formatAddress } from '@velluto/shared';
import type { Queryable } from '../db/transaction.js';
import type { LeadListQuery } from './schemas.js';

/** A stored attachment (file lives in STORAGE_DIR/uploads/<lead id>/<storedName>). */
export interface StoredAttachment extends LeadAttachmentInfo {
  storedName: string;
}

/** A row of `leads` joined with its source, campaign and people. */
export interface LeadRow {
  id: string;
  created_at: Date;
  updated_at: Date;
  status: LeadStatus;
  name: string;
  email: string | null;
  phone: string | null;
  phone_digits: string;
  location: string | null;
  renovation_type: string | null;
  budget: string | null;
  timeline: string | null;
  description: string | null;
  consent_at: Date | null;
  attachments: StoredAttachment[];
  consultation_at: Date | null;
  next_follow_up_at: Date | null;
  estimated_value_cents: string | null;
  lost_reason: LostReason | null;
  attribution: Attribution;
  source_id: string;
  source_key: string;
  source_name: string;
  campaign_id: string | null;
  campaign_name: string | null;
  owner_user_id: string | null;
  owner_name: string | null;
  created_by: string | null;
  created_by_name: string | null;
  customer_id: string | null;
  customer_number: number | null;
  customer_name: string | null;
  property_id: string | null;
  property_line1: string | null;
  property_line2: string | null;
  property_city: string | null;
  property_state: string | null;
  property_postal: string | null;
  opportunity_id: string | null;
  opportunity_status: 'open' | 'won' | 'lost' | null;
  opportunity_stage: string | null;
}

/** Lead with joins; `extra` adds leading columns (e.g. a window count). */
const selectLead = (extra = '') => `
  SELECT ${extra}l.id, l.created_at, l.updated_at, l.status, l.name, l.email, l.phone, l.phone_digits, l.location,
         l.renovation_type, l.budget, l.timeline, l.description, l.consent_at, l.attachments, l.consultation_at,
         l.next_follow_up_at, l.estimated_value_cents, l.lost_reason, l.attribution,
         l.source_id, s.key AS source_key, s.name AS source_name,
         l.campaign_id, c.name AS campaign_name,
         l.owner_user_id, o.full_name AS owner_name,
         l.created_by, cb.full_name AS created_by_name,
         l.customer_id, cu.number AS customer_number, cu.name AS customer_name,
         l.property_id, pr.address_line1 AS property_line1, pr.address_line2 AS property_line2, pr.city AS property_city,
         pr.state AS property_state, pr.postal_code AS property_postal,
         op.id AS opportunity_id, op.status AS opportunity_status, ops.name AS opportunity_stage
    FROM leads l
    JOIN lead_sources s ON s.id = l.source_id
    LEFT JOIN campaigns c ON c.id = l.campaign_id
    LEFT JOIN users o ON o.id = l.owner_user_id
    LEFT JOIN users cb ON cb.id = l.created_by
    LEFT JOIN customers cu ON cu.id = l.customer_id
    LEFT JOIN properties pr ON pr.id = l.property_id
    LEFT JOIN opportunities op ON op.lead_id = l.id
    LEFT JOIN pipeline_stages ops ON ops.id = op.stage_id`;

const iso = (d: Date | null) => d?.toISOString() ?? null;

export function toListItem(r: LeadRow): LeadListItem {
  return {
    id: r.id,
    createdAt: r.created_at.toISOString(),
    status: r.status,
    name: r.name,
    email: r.email,
    phone: r.phone,
    location: r.location,
    service: r.renovation_type,
    budget: r.budget,
    source: { id: r.source_id, key: r.source_key, name: r.source_name },
    campaign: r.campaign_id ? { id: r.campaign_id, name: r.campaign_name ?? '' } : null,
    owner: r.owner_user_id ? { id: r.owner_user_id, fullName: r.owner_name ?? '' } : null,
    nextFollowUpAt: iso(r.next_follow_up_at),
    attachmentCount: r.attachments.length,
    viaWebsite: r.created_by === null && r.consent_at !== null,
    opportunity: r.opportunity_id ? { id: r.opportunity_id, status: r.opportunity_status!, stageName: r.opportunity_stage ?? '' } : null,
  };
}

export function toDetail(r: LeadRow): LeadDetail {
  return {
    ...toListItem(r),
    updatedAt: r.updated_at.toISOString(),
    timeline: r.timeline,
    description: r.description,
    consentAt: iso(r.consent_at),
    consultationAt: iso(r.consultation_at),
    estimatedValueCents: r.estimated_value_cents === null ? null : Number(r.estimated_value_cents),
    lostReason: r.lost_reason,
    attachments: r.attachments.map(({ id, originalName, mimeType, size }) => ({ id, originalName, mimeType, size })),
    attribution: r.attribution,
    createdBy: r.created_by ? { id: r.created_by, fullName: r.created_by_name ?? '' } : null,
    customer: r.customer_id ? { id: r.customer_id, number: r.customer_number!, name: r.customer_name ?? '' } : null,
    property: r.property_id
      ? {
          id: r.property_id,
          address: formatAddress({
            addressLine1: r.property_line1 ?? '',
            addressLine2: r.property_line2,
            city: r.property_city ?? '',
            state: r.property_state ?? '',
            postalCode: r.property_postal,
          }),
        }
      : null,
  };
}

export async function findLead(db: Queryable, id: string, opts: { forUpdate?: boolean } = {}): Promise<LeadRow | null> {
  const { rows } = await db.query<LeadRow>(`${selectLead()} WHERE l.id = $1${opts.forUpdate ? ' FOR UPDATE OF l' : ''}`, [id]);
  return rows[0] ?? null;
}

export interface NewLead {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  location: string | null;
  service: string | null;
  budget: string | null;
  timeline: string | null;
  description: string | null;
  consentAt: Date | null;
  attachments: StoredAttachment[];
  sourceId: string;
  campaignId: string | null;
  ownerUserId: string | null;
  createdBy: string | null;
  nextFollowUpAt: string | null;
  consultationAt: string | null;
  estimatedValueCents: number | null;
  attribution: Attribution;
  meta: Record<string, unknown>;
}

export async function insertLead(db: Queryable, l: NewLead): Promise<void> {
  await db.query(
    `INSERT INTO leads (id, status, name, email, phone, location, renovation_type, budget, timeline, description, consent_at,
                        attachments, source_id, campaign_id, owner_user_id, created_by, next_follow_up_at, consultation_at,
                        estimated_value_cents, attribution, meta)
     VALUES ($1, 'new', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)`,
    [
      l.id,
      l.name,
      l.email,
      l.phone,
      l.location,
      l.service,
      l.budget,
      l.timeline,
      l.description,
      l.consentAt,
      JSON.stringify(l.attachments),
      l.sourceId,
      l.campaignId,
      l.ownerUserId,
      l.createdBy,
      l.nextFollowUpAt,
      l.consultationAt,
      l.estimatedValueCents,
      JSON.stringify(l.attribution),
      JSON.stringify(l.meta),
    ],
  );
}

/** Columns staff may change, by API field name. */
export const UPDATABLE_COLUMNS = {
  status: 'status',
  lostReason: 'lost_reason',
  name: 'name',
  email: 'email',
  phone: 'phone',
  location: 'location',
  service: 'renovation_type',
  budget: 'budget',
  timeline: 'timeline',
  description: 'description',
  sourceId: 'source_id',
  campaignId: 'campaign_id',
  ownerUserId: 'owner_user_id',
  nextFollowUpAt: 'next_follow_up_at',
  consultationAt: 'consultation_at',
  estimatedValueCents: 'estimated_value_cents',
} as const;
export type UpdatableField = keyof typeof UPDATABLE_COLUMNS;

export async function updateLead(db: Queryable, id: string, fields: Partial<Record<UpdatableField, unknown>>): Promise<void> {
  const sets: string[] = [];
  const values: unknown[] = [id];
  for (const [field, value] of Object.entries(fields)) {
    values.push(value);
    sets.push(`${UPDATABLE_COLUMNS[field as UpdatableField]} = $${values.length}`);
  }
  if (!sets.length) return;
  await db.query(`UPDATE leads SET ${sets.join(', ')}, updated_at = now() WHERE id = $1`, values);
}

export async function insertActivity(
  db: Queryable,
  a: { leadId: string; kind: LeadActivityKind; body?: string | null; authorId: string | null; details?: Record<string, unknown>; occurredAt?: string },
): Promise<void> {
  await db.query(
    `INSERT INTO lead_activities (lead_id, kind, body, author_user_id, details, occurred_at)
     VALUES ($1, $2, $3, $4, $5, coalesce($6::timestamptz, now()))`,
    [a.leadId, a.kind, a.body ?? null, a.authorId, JSON.stringify(a.details ?? {}), a.occurredAt ?? null],
  );
}

export async function listActivities(db: Queryable, leadId: string): Promise<LeadActivity[]> {
  const { rows } = await db.query<{
    id: string;
    occurred_at: Date;
    kind: LeadActivityKind;
    body: string | null;
    author_user_id: string | null;
    author_name: string | null;
    details: Record<string, unknown>;
  }>(
    `SELECT a.id::text, a.occurred_at, a.kind, a.body, a.author_user_id, u.full_name AS author_name, a.details
       FROM lead_activities a LEFT JOIN users u ON u.id = a.author_user_id
      WHERE a.lead_id = $1
      ORDER BY a.occurred_at DESC, a.id DESC`,
    [leadId],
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

export async function findDuplicates(db: Queryable, lead: Pick<LeadRow, 'id' | 'email' | 'phone_digits'>) {
  const { rows } = await db.query<{ id: string; name: string; status: LeadStatus; created_at: Date }>(
    `SELECT id, name, status, created_at FROM leads
      WHERE id <> $1
        AND ((coalesce($2, '') <> '' AND lower(email) = lower($2)) OR (length($3) >= 7 AND phone_digits = $3))
      ORDER BY created_at DESC LIMIT 5`,
    [lead.id, lead.email, lead.phone_digits],
  );
  return rows.map((r) => ({ id: r.id, name: r.name, status: r.status, createdAt: r.created_at.toISOString() }));
}

/** SQL for the instant the current day ends in the business time zone. */
const endOfToday = (tzParam: string) => `(((now() AT TIME ZONE ${tzParam})::date + 1)::timestamp AT TIME ZONE ${tzParam})`;

export async function listLeads(
  db: Queryable,
  q: LeadListQuery,
  ctx: { userId: string; timeZone: string },
): Promise<{ items: LeadListItem[]; total: number; counts: Record<LeadStatus, number> }> {
  const params: unknown[] = [];
  const p = (v: unknown) => {
    params.push(v);
    return `$${params.length}`;
  };
  const filters: string[] = [];
  if (q.owner === 'me') filters.push(`l.owner_user_id = ${p(ctx.userId)}`);
  else if (q.owner === 'unassigned') filters.push('l.owner_user_id IS NULL');
  else if (q.owner) filters.push(`l.owner_user_id = ${p(q.owner)}`);
  if (q.due === 'true') filters.push(`l.next_follow_up_at < ${endOfToday(p(ctx.timeZone))}`);
  if (q.source) filters.push(`l.source_id = ${p(q.source)}`);
  if (q.campaign) filters.push(`l.campaign_id = ${p(q.campaign)}`);
  if (q.q) {
    const like = p(`%${q.q.replace(/[\\%_]/g, '\\$&')}%`);
    const digits = q.q.replace(/\D/g, '');
    const phone = digits.length >= 3 ? ` OR l.phone_digits LIKE ${p(`%${digits}%`)}` : '';
    filters.push(`(l.name ILIKE ${like} OR l.email ILIKE ${like} OR l.location ILIKE ${like} OR l.renovation_type ILIKE ${like}${phone})`);
  }

  // Tab counts use every filter except the status filter.
  const baseWhere = filters.length ? `WHERE ${filters.join(' AND ')}` : '';
  const { rows: countRows } = await db.query<{ status: LeadStatus; n: number }>(
    `SELECT l.status, count(*)::int AS n FROM leads l ${baseWhere} GROUP BY l.status`,
    params,
  );
  const counts = Object.fromEntries(LEAD_STATUSES.map((s) => [s, 0])) as Record<LeadStatus, number>;
  for (const r of countRows) counts[r.status] = r.n;

  if (q.status === 'open') filters.push(`l.status = ANY(${p(OPEN_LEAD_STATUSES)})`);
  else if (q.status !== 'all') filters.push(`l.status = ${p(q.status)}`);
  const where = filters.length ? `WHERE ${filters.join(' AND ')}` : '';
  const order =
    q.sort === 'oldest'
      ? 'l.created_at ASC'
      : q.sort === 'follow_up'
        ? 'l.next_follow_up_at ASC NULLS LAST, l.created_at DESC'
        : 'l.created_at DESC';
  const { rows } = await db.query<LeadRow & { total: number }>(
    `${selectLead('count(*) OVER()::int AS total, ')} ${where} ORDER BY ${order}, l.id LIMIT ${p(q.limit)} OFFSET ${p(q.offset)}`,
    params,
  );
  return { items: rows.map(toListItem), total: rows[0]?.total ?? 0, counts };
}

export async function leadSummary(db: Queryable, ctx: { userId: string; timeZone: string }): Promise<LeadSummary> {
  const { rows } = await db.query<LeadSummary>(
    `SELECT count(*) FILTER (WHERE status = 'new')::int AS "new",
            count(*) FILTER (WHERE status = ANY($1) AND owner_user_id IS NULL)::int AS "unassigned",
            count(*) FILTER (WHERE status = ANY($1) AND next_follow_up_at < ${endOfToday('$3')})::int AS "followUpsDue",
            count(*) FILTER (WHERE status = ANY($1) AND owner_user_id = $2)::int AS "mine",
            count(*) FILTER (WHERE status = ANY($1))::int AS "open"
       FROM leads`,
    [OPEN_LEAD_STATUSES, ctx.userId, ctx.timeZone],
  );
  return rows[0]!;
}

/** Active users whose role may work leads. */
export async function listAssignees(db: Queryable, roles: readonly string[], onlyId?: string) {
  const { rows } = await db.query<{ id: string; full_name: string; role: string }>(
    `SELECT id, full_name, role FROM users
      WHERE status = 'active' AND role = ANY($1) AND ($2::uuid IS NULL OR id = $2)
      ORDER BY lower(full_name)`,
    [roles, onlyId ?? null],
  );
  return rows.map((r) => ({ id: r.id, fullName: r.full_name, role: r.role }));
}

/**
 * Where a website lead came from: a matching campaign code, else a matching
 * source key, else the Website source.
 */
export async function resolveWebsiteSource(db: Queryable, attribution: Attribution): Promise<{ sourceId: string; campaignId: string | null }> {
  const code = attribution.utm_campaign?.toLowerCase();
  if (code) {
    const { rows } = await db.query<{ id: string; source_id: string }>(`SELECT id, source_id FROM campaigns WHERE code = $1 AND active`, [code]);
    if (rows[0]) return { sourceId: rows[0].source_id, campaignId: rows[0].id };
  }
  const key = attribution.utm_source?.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  const { rows } = await db.query<{ id: string; key: string }>(
    `SELECT id, key FROM lead_sources WHERE key = 'website' OR (key = $1 AND active)`,
    [key || null],
  );
  const match = rows.find((r) => r.key === key) ?? rows.find((r) => r.key === 'website');
  return { sourceId: match!.id, campaignId: null };
}

export async function findSource(db: Queryable, id: string): Promise<{ id: string; name: string } | null> {
  const { rows } = await db.query<{ id: string; name: string }>('SELECT id, name FROM lead_sources WHERE id = $1', [id]);
  return rows[0] ?? null;
}

export async function findCampaign(db: Queryable, id: string): Promise<{ id: string; source_id: string; name: string } | null> {
  const { rows } = await db.query<{ id: string; source_id: string; name: string }>('SELECT id, source_id, name FROM campaigns WHERE id = $1', [id]);
  return rows[0] ?? null;
}
