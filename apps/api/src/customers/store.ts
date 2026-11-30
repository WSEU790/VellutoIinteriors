import {
  formatAddress,
  OPEN_LEAD_STATUSES,
  type CustomerActivityKind,
  type CustomerDetail,
  type CustomerHistoryEntry,
  type CustomerKind,
  type CustomerLeadSummary,
  type CustomerListItem,
  type CustomerMatch,
  type CustomerRef,
  type LeadStatus,
  type MaintenancePlan,
  type PreferredContact,
  type PropertyInfo,
} from '@velluto/shared';
import type { Queryable } from '../db/transaction.js';
import type { CustomerListQuery } from './schemas.js';

/** A row of `customers` with its people, source and primary (or first) property. */
export interface CustomerRow {
  id: string;
  number: number;
  kind: CustomerKind;
  name: string;
  company_name: string | null;
  email: string | null;
  phone: string | null;
  phone_digits: string;
  secondary_phone: string | null;
  preferred_contact: PreferredContact | null;
  billing_address: string | null;
  status: 'active' | 'archived';
  owner_user_id: string | null;
  owner_name: string | null;
  source_id: string | null;
  source_key: string | null;
  source_name: string | null;
  created_by: string | null;
  created_by_name: string | null;
  created_at: Date;
  updated_at: Date;
  p_line1: string | null;
  p_line2: string | null;
  p_city: string | null;
  p_state: string | null;
  p_postal: string | null;
  property_count: number;
  open_lead_count: number;
  on_plan: boolean;
}

export interface PropertyRow {
  id: string;
  customer_id: string;
  label: string | null;
  address_line1: string;
  address_line2: string | null;
  city: string;
  state: string;
  postal_code: string | null;
  access_notes: string | null;
  maintenance_plan: MaintenancePlan;
  maintenance_since: string | null;
  is_primary: boolean;
  archived: boolean;
  created_at: Date;
}

/** Open statuses as an SQL literal (constants, not user input). */
const OPEN_STATUSES_SQL = `'{${OPEN_LEAD_STATUSES.join(',')}}'::text[]`;

/** Phone numbers match on their last ten digits, so "+1 561…" and "561…" agree. */
export const phoneKey = (digits: string) => digits.slice(-10);

const selectCustomer = (extra = '') => `
  SELECT ${extra}c.id, c.number, c.kind, c.name, c.company_name, c.email, c.phone, c.phone_digits, c.secondary_phone,
         c.preferred_contact, c.billing_address, c.status, c.owner_user_id, o.full_name AS owner_name,
         c.source_id, s.key AS source_key, s.name AS source_name, c.created_by, cb.full_name AS created_by_name,
         c.created_at, c.updated_at,
         pp.address_line1 AS p_line1, pp.address_line2 AS p_line2, pp.city AS p_city, pp.state AS p_state, pp.postal_code AS p_postal,
         (SELECT count(*) FROM properties p WHERE p.customer_id = c.id AND NOT p.archived)::int AS property_count,
         (SELECT count(*) FROM leads l WHERE l.customer_id = c.id AND l.status = ANY(${OPEN_STATUSES_SQL}))::int AS open_lead_count,
         EXISTS (SELECT 1 FROM properties p WHERE p.customer_id = c.id AND NOT p.archived AND p.maintenance_plan <> 'none') AS on_plan
    FROM customers c
    LEFT JOIN users o ON o.id = c.owner_user_id
    LEFT JOIN users cb ON cb.id = c.created_by
    LEFT JOIN lead_sources s ON s.id = c.source_id
    LEFT JOIN LATERAL (
      SELECT p.address_line1, p.address_line2, p.city, p.state, p.postal_code
        FROM properties p WHERE p.customer_id = c.id AND NOT p.archived
       ORDER BY p.is_primary DESC, p.created_at, p.id LIMIT 1
    ) pp ON true`;

export function toListItem(r: CustomerRow): CustomerListItem {
  return {
    id: r.id,
    number: r.number,
    name: r.name,
    kind: r.kind,
    companyName: r.company_name,
    email: r.email,
    phone: r.phone,
    status: r.status,
    owner: r.owner_user_id ? { id: r.owner_user_id, fullName: r.owner_name ?? '' } : null,
    primaryAddress: r.p_line1
      ? formatAddress({ addressLine1: r.p_line1, addressLine2: r.p_line2, city: r.p_city ?? '', state: r.p_state ?? '', postalCode: r.p_postal })
      : null,
    propertyCount: r.property_count,
    openLeadCount: r.open_lead_count,
    onMaintenancePlan: r.on_plan,
    createdAt: r.created_at.toISOString(),
  };
}

export function toDetail(r: CustomerRow): CustomerDetail {
  return {
    ...toListItem(r),
    secondaryPhone: r.secondary_phone,
    preferredContact: r.preferred_contact,
    billingAddress: r.billing_address,
    source: r.source_id ? { id: r.source_id, key: r.source_key ?? '', name: r.source_name ?? '' } : null,
    createdBy: r.created_by ? { id: r.created_by, fullName: r.created_by_name ?? '' } : null,
    updatedAt: r.updated_at.toISOString(),
  };
}

export function toPropertyInfo(r: PropertyRow): PropertyInfo {
  return {
    id: r.id,
    label: r.label,
    addressLine1: r.address_line1,
    addressLine2: r.address_line2,
    city: r.city,
    state: r.state,
    postalCode: r.postal_code,
    accessNotes: r.access_notes,
    maintenancePlan: r.maintenance_plan,
    maintenanceSince: r.maintenance_since,
    isPrimary: r.is_primary,
    archived: r.archived,
    createdAt: r.created_at.toISOString(),
  };
}

export const propertyAddress = (r: PropertyRow) =>
  formatAddress({ addressLine1: r.address_line1, addressLine2: r.address_line2, city: r.city, state: r.state, postalCode: r.postal_code });

export async function findCustomer(db: Queryable, id: string, opts: { forUpdate?: boolean } = {}): Promise<CustomerRow | null> {
  if (opts.forUpdate) await db.query('SELECT 1 FROM customers WHERE id = $1 FOR UPDATE', [id]);
  const { rows } = await db.query<CustomerRow>(`${selectCustomer()} WHERE c.id = $1`, [id]);
  return rows[0] ?? null;
}

export interface NewCustomer {
  kind: CustomerKind;
  name: string;
  companyName: string | null;
  email: string | null;
  phone: string | null;
  secondaryPhone: string | null;
  preferredContact: PreferredContact | null;
  billingAddress: string | null;
  ownerUserId: string | null;
  sourceId: string | null;
  createdBy: string;
}

export async function insertCustomer(db: Queryable, c: NewCustomer): Promise<{ id: string; number: number }> {
  const { rows } = await db.query<{ id: string; number: number }>(
    `INSERT INTO customers (kind, name, company_name, email, phone, secondary_phone, preferred_contact, billing_address,
                            owner_user_id, source_id, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     RETURNING id, number`,
    [c.kind, c.name, c.companyName, c.email, c.phone, c.secondaryPhone, c.preferredContact, c.billingAddress, c.ownerUserId, c.sourceId, c.createdBy],
  );
  return rows[0]!;
}

export const CUSTOMER_COLUMNS = {
  kind: 'kind',
  name: 'name',
  companyName: 'company_name',
  email: 'email',
  phone: 'phone',
  secondaryPhone: 'secondary_phone',
  preferredContact: 'preferred_contact',
  billingAddress: 'billing_address',
  status: 'status',
  ownerUserId: 'owner_user_id',
  sourceId: 'source_id',
} as const;
export type CustomerField = keyof typeof CUSTOMER_COLUMNS;

export async function updateCustomer(db: Queryable, id: string, fields: Partial<Record<CustomerField, unknown>>): Promise<void> {
  const keys = Object.keys(fields) as CustomerField[];
  if (!keys.length) return;
  const sets = keys.map((k, i) => `${CUSTOMER_COLUMNS[k]} = $${i + 2}`);
  await db.query(`UPDATE customers SET ${sets.join(', ')}, updated_at = now() WHERE id = $1`, [id, ...keys.map((k) => fields[k])]);
}

export async function touchCustomer(db: Queryable, id: string): Promise<void> {
  await db.query('UPDATE customers SET updated_at = now() WHERE id = $1', [id]);
}

export async function insertCustomerActivity(
  db: Queryable,
  a: { customerId: string; kind: CustomerActivityKind; body?: string | null; authorId: string | null; details?: Record<string, unknown>; occurredAt?: string },
): Promise<void> {
  await db.query(
    `INSERT INTO customer_activities (customer_id, kind, body, author_user_id, details, occurred_at)
     VALUES ($1, $2, $3, $4, $5, coalesce($6::timestamptz, now()))`,
    [a.customerId, a.kind, a.body ?? null, a.authorId, JSON.stringify(a.details ?? {}), a.occurredAt ?? null],
  );
}

// ---------------------------------------------------------------------------
// Properties
// ---------------------------------------------------------------------------

const PROPERTY_SELECT = `SELECT id, customer_id, label, address_line1, address_line2, city, state, postal_code, access_notes,
         maintenance_plan, maintenance_since::text AS maintenance_since, is_primary, archived, created_at
    FROM properties`;

export async function listProperties(db: Queryable, customerId: string): Promise<PropertyRow[]> {
  const { rows } = await db.query<PropertyRow>(
    `${PROPERTY_SELECT} WHERE customer_id = $1 ORDER BY archived, is_primary DESC, created_at, id`,
    [customerId],
  );
  return rows;
}

export async function findProperty(db: Queryable, id: string, opts: { forUpdate?: boolean } = {}): Promise<PropertyRow | null> {
  const { rows } = await db.query<PropertyRow>(`${PROPERTY_SELECT} WHERE id = $1${opts.forUpdate ? ' FOR UPDATE' : ''}`, [id]);
  return rows[0] ?? null;
}

export interface NewProperty {
  label: string | null;
  addressLine1: string;
  addressLine2: string | null;
  city: string;
  state: string;
  postalCode: string | null;
  accessNotes: string | null;
  maintenancePlan: MaintenancePlan;
  maintenanceSince: string | null;
  isPrimary: boolean;
}

export async function insertProperty(db: Queryable, customerId: string, p: NewProperty): Promise<PropertyRow> {
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO properties (customer_id, label, address_line1, address_line2, city, state, postal_code, access_notes,
                             maintenance_plan, maintenance_since, is_primary)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
    [customerId, p.label, p.addressLine1, p.addressLine2, p.city, p.state, p.postalCode, p.accessNotes, p.maintenancePlan, p.maintenanceSince, p.isPrimary],
  );
  return (await findProperty(db, rows[0]!.id))!;
}

export const PROPERTY_COLUMNS = {
  label: 'label',
  addressLine1: 'address_line1',
  addressLine2: 'address_line2',
  city: 'city',
  state: 'state',
  postalCode: 'postal_code',
  accessNotes: 'access_notes',
  maintenancePlan: 'maintenance_plan',
  maintenanceSince: 'maintenance_since',
  isPrimary: 'is_primary',
  archived: 'archived',
} as const;
export type PropertyField = keyof typeof PROPERTY_COLUMNS;

export async function updateProperty(db: Queryable, id: string, fields: Partial<Record<PropertyField, unknown>>): Promise<void> {
  const keys = Object.keys(fields) as PropertyField[];
  if (!keys.length) return;
  const sets = keys.map((k, i) => `${PROPERTY_COLUMNS[k]} = $${i + 2}`);
  await db.query(`UPDATE properties SET ${sets.join(', ')}, updated_at = now() WHERE id = $1`, [id, ...keys.map((k) => fields[k])]);
}

/** Clears the primary flag on the customer's other properties (one primary at most). */
export async function clearPrimary(db: Queryable, customerId: string, exceptId?: string): Promise<void> {
  await db.query(
    `UPDATE properties SET is_primary = false, updated_at = now()
      WHERE customer_id = $1 AND is_primary AND ($2::uuid IS NULL OR id <> $2)`,
    [customerId, exceptId ?? null],
  );
}

export async function hasPrimary(db: Queryable, customerId: string): Promise<boolean> {
  const { rows } = await db.query('SELECT 1 FROM properties WHERE customer_id = $1 AND is_primary', [customerId]);
  return rows.length > 0;
}

// ---------------------------------------------------------------------------
// Listing, matching and history
// ---------------------------------------------------------------------------

export async function listCustomers(db: Queryable, q: CustomerListQuery): Promise<{ items: CustomerListItem[]; total: number }> {
  const params: unknown[] = [];
  const p = (v: unknown) => {
    params.push(v);
    return `$${params.length}`;
  };
  const filters: string[] = [];
  if (q.status !== 'all') filters.push(`c.status = ${p(q.status)}`);
  if (q.plan === 'any') {
    filters.push(`EXISTS (SELECT 1 FROM properties p WHERE p.customer_id = c.id AND NOT p.archived AND p.maintenance_plan <> 'none')`);
  } else if (q.plan) {
    filters.push(`EXISTS (SELECT 1 FROM properties p WHERE p.customer_id = c.id AND NOT p.archived AND p.maintenance_plan = ${p(q.plan)})`);
  }
  if (q.q) {
    const like = p(`%${q.q.replace(/[\\%_]/g, '\\$&')}%`);
    const digits = q.q.replace(/\D/g, '');
    const alternatives = [
      `c.name ILIKE ${like}`,
      `c.company_name ILIKE ${like}`,
      `c.email ILIKE ${like}`,
      `EXISTS (SELECT 1 FROM properties p WHERE p.customer_id = c.id
                  AND (p.address_line1 ILIKE ${like} OR p.city ILIKE ${like} OR p.label ILIKE ${like} OR p.postal_code LIKE ${like}))`,
    ];
    if (digits.length >= 3) alternatives.push(`c.phone_digits LIKE ${p(`%${digits}%`)}`);
    const number = /^c?-?\s*(\d{1,9})$/i.exec(q.q)?.[1];
    if (number) alternatives.push(`c.number = ${p(Number(number))}`);
    filters.push(`(${alternatives.join(' OR ')})`);
  }
  const where = filters.length ? `WHERE ${filters.join(' AND ')}` : '';
  const order = q.sort === 'recent' ? 'c.created_at DESC' : 'lower(c.name)';
  const { rows } = await db.query<CustomerRow & { total: number }>(
    `${selectCustomer('count(*) OVER()::int AS total, ')} ${where} ORDER BY ${order}, c.id LIMIT ${p(q.limit)} OFFSET ${p(q.offset)}`,
    params,
  );
  return { items: rows.map(toListItem), total: rows[0]?.total ?? 0 };
}

/** Customers sharing an email address or phone number (last ten digits, at least seven). */
export async function findMatches(
  db: Queryable,
  args: { email?: string | null; phoneDigits?: string | null; excludeId?: string | null; limit?: number },
): Promise<(CustomerRef & { companyName: string | null; email: string | null; phone: string | null; status: 'active' | 'archived'; matchedOn: ('email' | 'phone')[] })[]> {
  const email = args.email?.trim().toLowerCase() || null;
  const phone = args.phoneDigits && args.phoneDigits.length >= 7 ? phoneKey(args.phoneDigits) : null;
  if (!email && !phone) return [];
  const { rows } = await db.query<{
    id: string;
    number: number;
    name: string;
    company_name: string | null;
    email: string | null;
    phone: string | null;
    status: 'active' | 'archived';
    by_email: boolean;
    by_phone: boolean;
  }>(
    `SELECT id, number, name, company_name, email, phone, status,
            coalesce(email = $1, false) AS by_email,
            coalesce($2::text IS NOT NULL AND length(phone_digits) >= 7 AND right(phone_digits, 10) = $2, false) AS by_phone
       FROM customers
      WHERE ($3::uuid IS NULL OR id <> $3)
        AND (email = $1 OR ($2::text IS NOT NULL AND length(phone_digits) >= 7 AND right(phone_digits, 10) = $2))
      ORDER BY status, created_at DESC
      LIMIT $4`,
    [email, phone, args.excludeId ?? null, args.limit ?? 5],
  );
  return rows.map((r) => ({
    id: r.id,
    number: r.number,
    name: r.name,
    companyName: r.company_name,
    email: r.email,
    phone: r.phone,
    status: r.status,
    matchedOn: [...(r.by_email ? (['email'] as const) : []), ...(r.by_phone ? (['phone'] as const) : [])],
  }));
}

export async function matchesWithProperties(db: Queryable, args: Parameters<typeof findMatches>[1]): Promise<CustomerMatch[]> {
  const matches = await findMatches(db, args);
  if (!matches.length) return [];
  const { rows } = await db.query<PropertyRow>(
    `${PROPERTY_SELECT} WHERE customer_id = ANY($1) AND NOT archived ORDER BY is_primary DESC, created_at, id`,
    [matches.map((m) => m.id)],
  );
  return matches.map((m) => ({
    ...m,
    properties: rows.filter((r) => r.customer_id === m.id).map((r) => ({ id: r.id, address: propertyAddress(r), isPrimary: r.is_primary })),
  }));
}

export async function listCustomerLeads(db: Queryable, customerId: string): Promise<CustomerLeadSummary[]> {
  const { rows } = await db.query<{
    id: string;
    name: string;
    status: LeadStatus;
    renovation_type: string | null;
    created_at: Date;
    estimated_value_cents: string | null;
  }>(
    `SELECT id, name, status, renovation_type, created_at, estimated_value_cents
       FROM leads WHERE customer_id = $1 ORDER BY created_at DESC, id`,
    [customerId],
  );
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    status: r.status,
    service: r.renovation_type,
    createdAt: r.created_at.toISOString(),
    estimatedValueCents: r.estimated_value_cents === null ? null : Number(r.estimated_value_cents),
  }));
}

/** The customer's own timeline plus every activity of its linked leads, newest first. */
export async function listHistory(db: Queryable, customerId: string, limit = 500): Promise<CustomerHistoryEntry[]> {
  const { rows } = await db.query<{
    id: string;
    occurred_at: Date;
    kind: string;
    body: string | null;
    author_user_id: string | null;
    author_name: string | null;
    details: Record<string, unknown>;
    lead_id: string | null;
    lead_name: string | null;
    opportunity_id: string | null;
    opportunity_title: string | null;
  }>(
    // Lead entries written by the pipeline (via: pipeline) repeat the opportunity's own, so they are left out.
    `SELECT h.*, u.full_name AS author_name FROM (
        SELECT 'c' || a.id AS id, a.id AS seq, a.occurred_at, a.kind, a.body, a.author_user_id, a.details,
               NULL::uuid AS lead_id, NULL::text AS lead_name, NULL::uuid AS opportunity_id, NULL::text AS opportunity_title
          FROM customer_activities a WHERE a.customer_id = $1
        UNION ALL
        SELECT 'l' || a.id, a.id, a.occurred_at, a.kind, a.body, a.author_user_id, a.details, l.id, l.name, NULL, NULL
          FROM lead_activities a JOIN leads l ON l.id = a.lead_id
         WHERE l.customer_id = $1 AND coalesce(a.details->>'via', '') <> 'pipeline'
        UNION ALL
        SELECT 'o' || a.id, a.id, a.occurred_at, a.kind, a.body, a.author_user_id, a.details, NULL, NULL, o.id, o.title
          FROM opportunity_activities a JOIN opportunities o ON o.id = a.opportunity_id WHERE o.customer_id = $1
      ) h LEFT JOIN users u ON u.id = h.author_user_id
      ORDER BY h.occurred_at DESC, h.seq DESC
      LIMIT $2`,
    [customerId, limit],
  );
  return rows.map((r) => ({
    id: r.id,
    occurredAt: r.occurred_at.toISOString(),
    kind: r.kind,
    body: r.body,
    author: r.author_user_id ? { id: r.author_user_id, fullName: r.author_name ?? '' } : null,
    details: r.details,
    lead: r.lead_id ? { id: r.lead_id, name: r.lead_name ?? '' } : null,
    opportunity: r.opportunity_id ? { id: r.opportunity_id, title: r.opportunity_title ?? '' } : null,
  }));
}
