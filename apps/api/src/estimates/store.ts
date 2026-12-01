import {
  formatAddress,
  type AcceptanceInfo,
  type AcceptanceMethod,
  type CatalogItem,
  type CatalogKind,
  type DiscountKind,
  type EstimateContent,
  type EstimateEvent,
  type EstimateEventKind,
  type EstimateListItem,
  type EstimateSettings,
  type EstimateStatus,
  type EstimateTotals,
  type EstimateVersionSummary,
  type LineKind,
  type OpportunityEstimate,
  type PaymentAmount,
  type PaymentTerm,
  type ProposalSnapshot,
  type SectionKind,
  type VersionStatus,
} from '@velluto/shared';
import { queryAll, type Queryable } from '../db/transaction.js';
import type { RequestMeta } from '../identity/service.js';
import { cleanIp } from '../identity/sessions.js';
import type { CatalogCreateInput, DraftInput, EstimateListQuery, SettingsUpdateInput } from './schemas.js';

/** SQL for today's date in the business time zone. */
export const todaySql = (tzParam: string) => `(now() AT TIME ZONE ${tzParam})::date`;

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

interface SettingsRow {
  business_name: string;
  tagline: string | null;
  address: string | null;
  phone: string | null;
  email: string | null;
  website: string | null;
  license_number: string | null;
  default_tax_rate_bp: number;
  default_valid_days: number;
  default_terms: string;
  default_payment_schedule: PaymentTerm[];
  updated_at: Date;
}

export async function getSettings(db: Queryable): Promise<EstimateSettings> {
  const { rows } = await db.query<SettingsRow>('SELECT * FROM estimate_settings');
  const r = rows[0]!;
  return {
    businessName: r.business_name,
    tagline: r.tagline,
    address: r.address,
    phone: r.phone,
    email: r.email,
    website: r.website,
    licenseNumber: r.license_number,
    defaultTaxRateBp: r.default_tax_rate_bp,
    defaultValidDays: r.default_valid_days,
    defaultTerms: r.default_terms,
    defaultPaymentSchedule: r.default_payment_schedule.map((p) => ({
      kind: p.kind,
      label: p.label,
      due: p.due ?? null,
      percentBp: p.percentBp ?? null,
      amountCents: p.amountCents ?? null,
    })),
    updatedAt: r.updated_at.toISOString(),
  };
}

export async function saveSettings(db: Queryable, s: SettingsUpdateInput, userId: string): Promise<void> {
  await db.query(
    `UPDATE estimate_settings SET business_name = $1, tagline = $2, address = $3, phone = $4, email = $5, website = $6, license_number = $7,
            default_tax_rate_bp = $8, default_valid_days = $9, default_terms = $10, default_payment_schedule = $11,
            updated_at = now(), updated_by = $12`,
    [
      s.businessName,
      s.tagline ?? null,
      s.address ?? null,
      s.phone ?? null,
      s.email ?? null,
      s.website ?? null,
      s.licenseNumber ?? null,
      s.defaultTaxRateBp,
      s.defaultValidDays,
      s.defaultTerms,
      JSON.stringify(s.defaultPaymentSchedule),
      userId,
    ],
  );
}

// ---------------------------------------------------------------------------
// Catalogue
// ---------------------------------------------------------------------------

interface CatalogRow {
  id: string;
  kind: CatalogKind;
  code: string | null;
  name: string;
  description: string | null;
  unit: string;
  unit_price_cents: string;
  taxable: boolean;
  active: boolean;
  updated_at: Date;
}

const toCatalogItem = (r: CatalogRow): CatalogItem => ({
  id: r.id,
  kind: r.kind,
  code: r.code,
  name: r.name,
  description: r.description,
  unit: r.unit,
  unitPriceCents: Number(r.unit_price_cents),
  taxable: r.taxable,
  active: r.active,
  updatedAt: r.updated_at.toISOString(),
});

export async function listCatalog(db: Queryable, q: { q?: string; kind?: CatalogKind; includeInactive?: boolean }): Promise<CatalogItem[]> {
  const params: unknown[] = [];
  const p = (v: unknown) => {
    params.push(v);
    return `$${params.length}`;
  };
  const filters: string[] = [];
  if (!q.includeInactive) filters.push('active');
  if (q.kind) filters.push(`kind = ${p(q.kind)}`);
  if (q.q) {
    const like = p(`%${q.q.replace(/[\\%_]/g, '\\$&')}%`);
    filters.push(`(name ILIKE ${like} OR code ILIKE ${like} OR description ILIKE ${like})`);
  }
  const { rows } = await db.query<CatalogRow>(
    `SELECT * FROM catalog_items ${filters.length ? `WHERE ${filters.join(' AND ')}` : ''} ORDER BY active DESC, kind, lower(name) LIMIT 1000`,
    params,
  );
  return rows.map(toCatalogItem);
}

export async function findCatalogItem(db: Queryable, id: string, opts: { forUpdate?: boolean } = {}): Promise<CatalogItem | null> {
  const { rows } = await db.query<CatalogRow>(`SELECT * FROM catalog_items WHERE id = $1${opts.forUpdate ? ' FOR UPDATE' : ''}`, [id]);
  return rows[0] ? toCatalogItem(rows[0]) : null;
}

export async function insertCatalogItem(db: Queryable, c: CatalogCreateInput, userId: string): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO catalog_items (kind, code, name, description, unit, unit_price_cents, taxable, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
    [c.kind, c.code ?? null, c.name, c.description ?? null, c.unit, c.unitPriceCents, c.taxable, userId],
  );
  return rows[0]!.id;
}

const CATALOG_COLUMNS = {
  kind: 'kind',
  code: 'code',
  name: 'name',
  description: 'description',
  unit: 'unit',
  unitPriceCents: 'unit_price_cents',
  taxable: 'taxable',
  active: 'active',
} as const;
export type CatalogField = keyof typeof CATALOG_COLUMNS;

export async function updateCatalogItem(db: Queryable, id: string, fields: Partial<Record<CatalogField, unknown>>): Promise<void> {
  const keys = Object.keys(fields) as CatalogField[];
  if (!keys.length) return;
  await db.query(`UPDATE catalog_items SET ${keys.map((k, i) => `${CATALOG_COLUMNS[k]} = $${i + 2}`).join(', ')}, updated_at = now() WHERE id = $1`, [
    id,
    ...keys.map((k) => fields[k]),
  ]);
}

// ---------------------------------------------------------------------------
// Estimates
// ---------------------------------------------------------------------------

export interface EstimateRow {
  id: string;
  number: number;
  title: string;
  status: EstimateStatus;
  opportunity_id: string;
  opportunity_title: string;
  opportunity_status: 'open' | 'won' | 'lost';
  stage_name: string;
  customer_id: string;
  customer_number: number;
  customer_name: string;
  customer_company: string | null;
  voided_at: Date | null;
  void_reason: string | null;
  created_by: string | null;
  created_by_name: string | null;
  created_at: Date;
  updated_at: Date;
  latest_version: number;
  has_draft: boolean;
  total_cents: string | null;
  valid_until: string | null;
}

/**
 * An estimate with its overall status: void, accepted, else the latest
 * issued-or-later version (issued, expired once past its date, declined),
 * else draft. `$1` is the business time zone.
 */
const SELECT_ESTIMATES = `
  SELECT * FROM (
    SELECT e.id, e.number, e.title, e.opportunity_id, o.title AS opportunity_title, o.status AS opportunity_status, st.name AS stage_name,
           e.customer_id, c.number AS customer_number, c.name AS customer_name, c.company_name AS customer_company,
           e.voided_at, e.void_reason, e.created_by, cb.full_name AS created_by_name, e.created_at, e.updated_at,
           lv.version AS latest_version, (dv.id IS NOT NULL) AS has_draft,
           coalesce(acc.total_cents, li.total_cents, dv.total_cents, 0) AS total_cents,
           to_char(coalesce(CASE WHEN li.status = 'issued' THEN li.valid_until END, dv.valid_until, li.valid_until), 'YYYY-MM-DD') AS valid_until,
           CASE WHEN e.voided_at IS NOT NULL THEN 'void'
                WHEN acc.total_cents IS NOT NULL THEN 'accepted'
                WHEN li.status = 'issued' AND li.valid_until < ${todaySql('$1')} THEN 'expired'
                WHEN li.status = 'issued' THEN 'issued'
                WHEN li.status = 'declined' THEN 'declined'
                ELSE 'draft' END AS status
      FROM estimates e
      JOIN opportunities o ON o.id = e.opportunity_id
      JOIN pipeline_stages st ON st.id = o.stage_id
      JOIN customers c ON c.id = e.customer_id
      LEFT JOIN users cb ON cb.id = e.created_by
      LEFT JOIN LATERAL (SELECT version FROM estimate_versions WHERE estimate_id = e.id ORDER BY version DESC LIMIT 1) lv ON true
      LEFT JOIN LATERAL (SELECT status, valid_until, total_cents FROM estimate_versions
                          WHERE estimate_id = e.id AND status <> 'draft' ORDER BY version DESC LIMIT 1) li ON true
      LEFT JOIN LATERAL (SELECT a.total_cents FROM estimate_versions v JOIN estimate_acceptances a ON a.version_id = v.id
                          WHERE v.estimate_id = e.id) acc ON true
      LEFT JOIN LATERAL (SELECT id, total_cents, valid_until FROM estimate_versions WHERE estimate_id = e.id AND status = 'draft') dv ON true
  ) x`;

export function toListItem(r: EstimateRow): EstimateListItem {
  return {
    id: r.id,
    number: r.number,
    title: r.title,
    status: r.status,
    latestVersion: r.latest_version,
    hasDraft: r.has_draft,
    totalCents: Number(r.total_cents ?? 0),
    validUntil: r.valid_until,
    customer: { id: r.customer_id, number: r.customer_number, name: r.customer_name, companyName: r.customer_company },
    opportunity: { id: r.opportunity_id, title: r.opportunity_title },
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
  };
}

export async function findEstimate(db: Queryable, id: string, timeZone: string, opts: { forUpdate?: boolean } = {}): Promise<EstimateRow | null> {
  if (opts.forUpdate) await db.query('SELECT 1 FROM estimates WHERE id = $1 FOR UPDATE', [id]);
  const { rows } = await db.query<EstimateRow>(`${SELECT_ESTIMATES} WHERE x.id = $2`, [timeZone, id]);
  return rows[0] ?? null;
}

export async function listEstimates(db: Queryable, q: EstimateListQuery, timeZone: string): Promise<{ items: EstimateListItem[]; total: number }> {
  const params: unknown[] = [timeZone];
  const p = (v: unknown) => {
    params.push(v);
    return `$${params.length}`;
  };
  const filters: string[] = [];
  if (q.status === 'active') filters.push(`x.status <> 'void'`);
  else if (q.status !== 'all') filters.push(`x.status = ${p(q.status)}`);
  if (q.opportunity) filters.push(`x.opportunity_id = ${p(q.opportunity)}`);
  if (q.customer) filters.push(`x.customer_id = ${p(q.customer)}`);
  if (q.q) {
    const like = p(`%${q.q.replace(/[\\%_]/g, '\\$&')}%`);
    const alternatives = [`x.title ILIKE ${like}`, `x.customer_name ILIKE ${like}`, `x.customer_company ILIKE ${like}`, `x.opportunity_title ILIKE ${like}`];
    const number = /^[ec]?-?\s*(\d{1,9})$/i.exec(q.q)?.[1];
    if (number) alternatives.push(`x.number = ${p(Number(number))}`, `x.customer_number = ${p(Number(number))}`);
    filters.push(`(${alternatives.join(' OR ')})`);
  }
  const where = filters.length ? `WHERE ${filters.join(' AND ')}` : '';
  const { rows } = await db.query<EstimateRow & { full_count: number }>(
    `SELECT *, count(*) OVER()::int AS full_count FROM (${SELECT_ESTIMATES} ${where}) y ORDER BY y.updated_at DESC, y.id LIMIT ${p(q.limit)} OFFSET ${p(q.offset)}`,
    params,
  );
  return { items: rows.map(toListItem), total: rows[0]?.full_count ?? 0 };
}

export async function opportunityEstimates(db: Queryable, opportunityId: string, timeZone: string): Promise<OpportunityEstimate[]> {
  const { rows } = await db.query<EstimateRow>(`${SELECT_ESTIMATES} WHERE x.opportunity_id = $2 ORDER BY x.created_at DESC`, [timeZone, opportunityId]);
  return rows.map((r) => ({ id: r.id, number: r.number, title: r.title, status: r.status, latestVersion: r.latest_version, totalCents: Number(r.total_cents ?? 0) }));
}

/** Accepted estimates on an opportunity (other than `exceptEstimateId`), with their accepted totals. */
export async function acceptedOnOpportunity(db: Queryable, opportunityId: string, exceptEstimateId?: string): Promise<{ id: string; number: number; totalCents: number }[]> {
  const { rows } = await db.query<{ id: string; number: number; total_cents: string }>(
    `SELECT e.id, e.number, a.total_cents
       FROM estimates e
       JOIN estimate_versions v ON v.estimate_id = e.id AND v.status = 'accepted'
       JOIN estimate_acceptances a ON a.version_id = v.id
      WHERE e.opportunity_id = $1 AND e.id IS DISTINCT FROM $2::uuid
      ORDER BY e.number`,
    [opportunityId, exceptEstimateId ?? null],
  );
  return rows.map((r) => ({ id: r.id, number: r.number, totalCents: Number(r.total_cents) }));
}

export async function insertEstimate(db: Queryable, e: { opportunityId: string; customerId: string; title: string; createdBy: string }): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    'INSERT INTO estimates (opportunity_id, customer_id, title, created_by) VALUES ($1, $2, $3, $4) RETURNING id',
    [e.opportunityId, e.customerId, e.title, e.createdBy],
  );
  return rows[0]!.id;
}

export async function touchEstimate(db: Queryable, id: string, title?: string): Promise<void> {
  await db.query('UPDATE estimates SET updated_at = now(), title = coalesce($2, title) WHERE id = $1', [id, title ?? null]);
}

// ---------------------------------------------------------------------------
// Versions
// ---------------------------------------------------------------------------

export interface VersionRow {
  id: string;
  estimate_id: string;
  version: number;
  status: VersionStatus;
  title: string;
  introduction: string | null;
  terms: string | null;
  property_id: string | null;
  p_label: string | null;
  p_line1: string | null;
  p_line2: string | null;
  p_city: string | null;
  p_state: string | null;
  p_postal: string | null;
  valid_until: string | null;
  expired: boolean;
  tax_rate_bp: number;
  discount_kind: DiscountKind;
  discount_value: string;
  discount_label: string | null;
  subtotal_cents: string | null;
  discount_cents: string | null;
  tax_cents: string | null;
  total_cents: string | null;
  snapshot: ProposalSnapshot | null;
  issued_at: Date | null;
  issued_by: string | null;
  issued_by_name: string | null;
  superseded_at: Date | null;
  declined_at: Date | null;
  decline_reason: string | null;
  created_at: Date;
  updated_at: Date;
}

/** `$1` is the business time zone. */
const SELECT_VERSION = `
  SELECT v.id, v.estimate_id, v.version, v.status, v.title, v.introduction, v.terms, v.property_id,
         p.label AS p_label, p.address_line1 AS p_line1, p.address_line2 AS p_line2, p.city AS p_city, p.state AS p_state, p.postal_code AS p_postal,
         to_char(v.valid_until, 'YYYY-MM-DD') AS valid_until,
         (v.status = 'issued' AND v.valid_until < ${todaySql('$1')}) AS expired,
         v.tax_rate_bp, v.discount_kind, v.discount_value, v.discount_label,
         v.subtotal_cents, v.discount_cents, v.tax_cents, v.total_cents, v.snapshot,
         v.issued_at, v.issued_by, ib.full_name AS issued_by_name, v.superseded_at, v.declined_at, v.decline_reason, v.created_at, v.updated_at
    FROM estimate_versions v
    LEFT JOIN properties p ON p.id = v.property_id
    LEFT JOIN users ib ON ib.id = v.issued_by`;

export const propertyOf = (v: VersionRow) =>
  v.property_id
    ? { id: v.property_id, label: v.p_label, address: formatAddress({ addressLine1: v.p_line1 ?? '', addressLine2: v.p_line2, city: v.p_city ?? '', state: v.p_state ?? '', postalCode: v.p_postal }) }
    : null;

export async function findVersion(db: Queryable, estimateId: string, version: number, timeZone: string): Promise<VersionRow | null> {
  const { rows } = await db.query<VersionRow>(`${SELECT_VERSION} WHERE v.estimate_id = $2 AND v.version = $3`, [timeZone, estimateId, version]);
  return rows[0] ?? null;
}

export async function findDraft(db: Queryable, estimateId: string, timeZone: string): Promise<VersionRow | null> {
  const { rows } = await db.query<VersionRow>(`${SELECT_VERSION} WHERE v.estimate_id = $2 AND v.status = 'draft'`, [timeZone, estimateId]);
  return rows[0] ?? null;
}

export async function latestVersion(db: Queryable, estimateId: string, timeZone: string): Promise<VersionRow | null> {
  const { rows } = await db.query<VersionRow>(`${SELECT_VERSION} WHERE v.estimate_id = $2 ORDER BY v.version DESC LIMIT 1`, [timeZone, estimateId]);
  return rows[0] ?? null;
}

export async function listVersionSummaries(db: Queryable, estimateId: string, timeZone: string): Promise<EstimateVersionSummary[]> {
  const { rows } = await db.query<VersionRow & { accepted_at: Date | null }>(
    `SELECT x.*, a.accepted_at FROM (${SELECT_VERSION} WHERE v.estimate_id = $2) x
       LEFT JOIN estimate_acceptances a ON a.version_id = x.id
      ORDER BY x.version DESC`,
    [timeZone, estimateId],
  );
  return rows.map((r) => ({
    id: r.id,
    version: r.version,
    status: r.status,
    totalCents: Number(r.total_cents ?? 0),
    validUntil: r.valid_until,
    expired: r.expired,
    issuedAt: r.issued_at?.toISOString() ?? null,
    acceptedAt: r.accepted_at?.toISOString() ?? null,
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
  }));
}

export async function insertVersion(db: Queryable, v: { estimateId: string; version: number; title: string; createdBy: string }): Promise<string> {
  const { rows } = await db.query<{ id: string }>('INSERT INTO estimate_versions (estimate_id, version, title, created_by) VALUES ($1, $2, $3, $4) RETURNING id', [
    v.estimateId,
    v.version,
    v.title,
    v.createdBy,
  ]);
  return rows[0]!.id;
}

/** A version's content, with sections and lines keyed by their ids. */
export async function loadContent(db: Queryable, v: VersionRow): Promise<EstimateContent> {
  const [{ rows: sections }, { rows: items }, { rows: payments }] = await queryAll(db, [
    () => db.query<{ id: string; kind: SectionKind; title: string; description: string | null }>(
      'SELECT id, kind, title, description FROM estimate_sections WHERE version_id = $1 ORDER BY position',
      [v.id],
    ),
    () => db.query<{
      id: string;
      section_id: string;
      kind: LineKind;
      catalog_item_id: string | null;
      name: string;
      description: string | null;
      quantity: string;
      unit: string;
      unit_price_cents: string;
      taxable: boolean;
      selected: boolean;
    }>(
      `SELECT id, section_id, kind, catalog_item_id, name, description, quantity::text, unit, unit_price_cents, taxable, selected
         FROM estimate_items WHERE version_id = $1 ORDER BY position`,
      [v.id],
    ),
    () => db.query<{ kind: PaymentTerm['kind']; label: string; due: string | null; percent_bp: number | null; amount_cents: string | null }>(
      'SELECT kind, label, due, percent_bp, amount_cents FROM estimate_payments WHERE version_id = $1 ORDER BY position',
      [v.id],
    ),
  ]);
  return {
    title: v.title,
    introduction: v.introduction,
    terms: v.terms,
    propertyId: v.property_id,
    validUntil: v.valid_until,
    taxRateBp: v.tax_rate_bp,
    discount: { kind: v.discount_kind, value: Number(v.discount_value), label: v.discount_label },
    sections: sections.map((s) => ({
      key: s.id,
      kind: s.kind,
      title: s.title,
      description: s.description,
      lines: items
        .filter((i) => i.section_id === s.id)
        .map((i) => ({
          key: i.id,
          kind: i.kind,
          catalogItemId: i.catalog_item_id,
          name: i.name,
          description: i.description,
          // numeric(12,3) comes back as "2.500": show it as entered.
          quantity: i.quantity.includes('.') ? i.quantity.replace(/0+$/, '').replace(/\.$/, '') : i.quantity,
          unit: i.unit,
          unitPriceCents: Number(i.unit_price_cents),
          taxable: i.taxable,
          selected: i.selected,
        })),
    })),
    payments: payments.map((p) => ({ kind: p.kind, label: p.label, due: p.due, percentBp: p.percent_bp, amountCents: p.amount_cents === null ? null : Number(p.amount_cents) })),
  };
}

/** Replaces a draft's content (the database refuses this for any other version). */
export async function writeContent(db: Queryable, versionId: string, c: DraftInput, totals: EstimateTotals): Promise<void> {
  await db.query(
    `UPDATE estimate_versions
        SET title = $2, introduction = $3, terms = $4, property_id = $5, valid_until = $6, tax_rate_bp = $7,
            discount_kind = $8, discount_value = $9, discount_label = $10,
            subtotal_cents = $11, discount_cents = $12, tax_cents = $13, total_cents = $14, updated_at = now()
      WHERE id = $1`,
    [
      versionId,
      c.title,
      c.introduction ?? null,
      c.terms ?? null,
      c.propertyId ?? null,
      c.validUntil ?? null,
      c.taxRateBp,
      c.discount.kind,
      c.discount.kind === 'none' ? 0 : c.discount.value,
      c.discount.label ?? null,
      totals.subtotalCents,
      totals.discountCents,
      totals.taxCents,
      totals.totalCents,
    ],
  );
  await db.query('DELETE FROM estimate_sections WHERE version_id = $1', [versionId]);
  await db.query('DELETE FROM estimate_payments WHERE version_id = $1', [versionId]);

  if (c.sections.length) {
    const { rows: sectionIds } = await db.query<{ id: string; position: number }>(
      `INSERT INTO estimate_sections (version_id, position, kind, title, description)
       SELECT $1, s.ord - 1, s.kind, s.title, s.description FROM unnest($2::text[], $3::text[], $4::text[]) WITH ORDINALITY AS s(kind, title, description, ord)
       RETURNING id, position`,
      [versionId, c.sections.map((s) => s.kind), c.sections.map((s) => s.title), c.sections.map((s) => s.description ?? null)],
    );
    const byPosition = new Map(sectionIds.map((r) => [r.position, r.id]));
    const lines = c.sections.flatMap((s, si) => s.lines.map((l, li) => ({ ...l, sectionId: byPosition.get(si)!, position: li, sectionKind: s.kind })));
    if (lines.length) {
      await db.query(
        `INSERT INTO estimate_items (version_id, section_id, position, kind, catalog_item_id, name, description, quantity, unit, unit_price_cents, taxable, selected)
         SELECT $1, * FROM unnest($2::uuid[], $3::int[], $4::text[], $5::uuid[], $6::text[], $7::text[], $8::numeric[], $9::text[], $10::bigint[], $11::bool[], $12::bool[])`,
        [
          versionId,
          lines.map((l) => l.sectionId),
          lines.map((l) => l.position),
          lines.map((l) => l.kind),
          lines.map((l) => l.catalogItemId ?? null),
          lines.map((l) => l.name),
          lines.map((l) => l.description ?? null),
          lines.map((l) => l.quantity),
          lines.map((l) => l.unit),
          lines.map((l) => l.unitPriceCents),
          lines.map((l) => l.taxable),
          // Included lines are always in the price.
          lines.map((l) => l.sectionKind === 'included' || l.selected),
        ],
      );
    }
  }
  await db.query(
    `INSERT INTO estimate_payments (version_id, position, kind, label, due, percent_bp, amount_cents)
     SELECT $1, p.ord - 1, p.kind, p.label, p.due, p.percent_bp, p.amount_cents
       FROM unnest($2::text[], $3::text[], $4::text[], $5::int[], $6::bigint[]) WITH ORDINALITY AS p(kind, label, due, percent_bp, amount_cents, ord)`,
    [
      versionId,
      c.payments.map((p) => p.kind),
      c.payments.map((p) => p.label),
      c.payments.map((p) => p.due),
      c.payments.map((p) => p.percentBp),
      c.payments.map((p) => p.amountCents),
    ],
  );
}

// ---------------------------------------------------------------------------
// Acceptances and events
// ---------------------------------------------------------------------------

export async function insertAcceptance(
  db: Queryable,
  a: {
    versionId: string;
    acceptedAt: string;
    signerName: string;
    signerEmail: string | null;
    method: AcceptanceMethod;
    selectedLineIds: string[];
    totals: EstimateTotals;
    acceptedAfterExpiry: boolean;
    note: string | null;
    recordedBy: string;
  },
): Promise<void> {
  await db.query(
    `INSERT INTO estimate_acceptances (version_id, accepted_at, signer_name, signer_email, method, selected_item_ids,
                                       subtotal_cents, discount_cents, tax_cents, total_cents, payments, accepted_after_expiry, note, recorded_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
    [
      a.versionId,
      a.acceptedAt,
      a.signerName,
      a.signerEmail,
      a.method,
      a.selectedLineIds,
      a.totals.subtotalCents,
      a.totals.discountCents,
      a.totals.taxCents,
      a.totals.totalCents,
      JSON.stringify(a.totals.payments),
      a.acceptedAfterExpiry,
      a.note,
      a.recordedBy,
    ],
  );
}

export async function findAcceptance(db: Queryable, versionId: string): Promise<AcceptanceInfo | null> {
  const { rows } = await db.query<{
    accepted_at: Date;
    signer_name: string;
    signer_email: string | null;
    method: AcceptanceMethod;
    selected_item_ids: string[];
    subtotal_cents: string;
    discount_cents: string;
    tax_cents: string;
    total_cents: string;
    payments: PaymentAmount[];
    accepted_after_expiry: boolean;
    note: string | null;
    recorded_by: string;
    recorded_by_name: string;
    recorded_at: Date;
  }>(
    `SELECT a.*, u.full_name AS recorded_by_name FROM estimate_acceptances a JOIN users u ON u.id = a.recorded_by WHERE a.version_id = $1`,
    [versionId],
  );
  const r = rows[0];
  if (!r) return null;
  return {
    acceptedAt: r.accepted_at.toISOString(),
    signerName: r.signer_name,
    signerEmail: r.signer_email,
    method: r.method,
    selectedLineKeys: r.selected_item_ids,
    subtotalCents: Number(r.subtotal_cents),
    discountCents: Number(r.discount_cents),
    taxCents: Number(r.tax_cents),
    totalCents: Number(r.total_cents),
    payments: r.payments,
    acceptedAfterExpiry: r.accepted_after_expiry,
    note: r.note,
    recordedBy: { id: r.recorded_by, fullName: r.recorded_by_name },
    recordedAt: r.recorded_at.toISOString(),
  };
}

export async function insertEvent(
  db: Queryable,
  e: { estimateId: string; version: number | null; kind: EstimateEventKind; actorId: string | null; meta?: RequestMeta; details?: Record<string, unknown> },
): Promise<void> {
  await db.query(
    `INSERT INTO estimate_events (estimate_id, version, kind, actor_user_id, ip, user_agent, details)
     VALUES ($1, $2, $3, $4, $5::inet, $6, $7)`,
    [e.estimateId, e.version, e.kind, e.actorId, cleanIp(e.meta?.ip), e.meta?.userAgent?.slice(0, 300) ?? null, JSON.stringify(e.details ?? {})],
  );
}

export async function listEvents(db: Queryable, estimateId: string): Promise<EstimateEvent[]> {
  const { rows } = await db.query<{ id: string; kind: EstimateEventKind; version: number | null; occurred_at: Date; actor_user_id: string | null; actor_name: string | null; details: Record<string, unknown> }>(
    `SELECT e.id::text, e.kind, e.version, e.occurred_at, e.actor_user_id, u.full_name AS actor_name, e.details
       FROM estimate_events e LEFT JOIN users u ON u.id = e.actor_user_id
      WHERE e.estimate_id = $1 ORDER BY e.id DESC`,
    [estimateId],
  );
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    version: r.version,
    occurredAt: r.occurred_at.toISOString(),
    actor: r.actor_user_id ? { id: r.actor_user_id, fullName: r.actor_name ?? '' } : null,
    details: r.details,
  }));
}
