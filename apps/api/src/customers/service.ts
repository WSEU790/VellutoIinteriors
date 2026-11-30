import type pg from 'pg';
import { customerNumber, hasPermission, ROLES, type CustomerDetailResponse, type CustomerListResponse, type CustomerMatch, type LeadDetailResponse } from '@velluto/shared';
import { withTransaction } from '../db/transaction.js';
import type { AuthContext } from '../identity/service.js';
import { findLead, findSource, insertActivity, listAssignees } from '../leads/store.js';
import { HttpError } from '../middleware/errors.js';
import type { LeadService } from '../leads/service.js';
import type { PipelineService } from '../pipeline/service.js';
import { customerOpportunities } from '../pipeline/store.js';
import { projectRefsWhere } from '../projects/store.js';
import type {
  ConvertLeadInput,
  CustomerCreateInput,
  CustomerListQuery,
  CustomerUpdateInput,
  PropertyInput,
  PropertyUpdate,
} from './schemas.js';
import {
  clearPrimary,
  findCustomer,
  findMatches,
  findProperty,
  hasPrimary,
  insertCustomer,
  insertCustomerActivity,
  insertProperty,
  listCustomerLeads,
  listCustomers,
  listHistory,
  listProperties,
  matchesWithProperties,
  propertyAddress,
  toDetail,
  toPropertyInfo,
  touchCustomer,
  updateCustomer,
  updateProperty,
  type CustomerField,
  type CustomerRow,
  type PropertyField,
  type PropertyRow,
} from './store.js';

/** Roles whose members can own (look after) a customer account. */
export const CUSTOMER_OWNER_ROLES = ROLES.filter((r) => hasPermission(r, 'customers:write'));

const REVIEW = 'Please review the highlighted fields.';

type Db = pg.PoolClient;

export class CustomerService {
  constructor(
    private readonly pool: pg.Pool,
    private readonly leads: LeadService,
    private readonly pipeline: PipelineService,
  ) {}

  list(query: CustomerListQuery): Promise<CustomerListResponse> {
    return listCustomers(this.pool, query);
  }

  owners() {
    return listAssignees(this.pool, CUSTOMER_OWNER_ROLES);
  }

  matches(args: { email?: string; phone?: string; exclude?: string }): Promise<CustomerMatch[]> {
    return matchesWithProperties(this.pool, { email: args.email, phoneDigits: args.phone?.replace(/\D/g, ''), excludeId: args.exclude });
  }

  async get(id: string): Promise<CustomerDetailResponse> {
    const row = await findCustomer(this.pool, id);
    if (!row) throw new HttpError(404, 'Customer not found.');
    const [properties, leads, opportunities, projects, history, duplicates] = await Promise.all([
      listProperties(this.pool, id),
      listCustomerLeads(this.pool, id),
      customerOpportunities(this.pool, id),
      projectRefsWhere(this.pool, 'customer_id', id),
      listHistory(this.pool, id),
      findMatches(this.pool, { email: row.email, phoneDigits: row.phone_digits, excludeId: id }),
    ]);
    return {
      customer: toDetail(row),
      properties: properties.map(toPropertyInfo),
      leads,
      opportunities,
      projects,
      history,
      possibleDuplicates: duplicates.map((d) => ({ id: d.id, number: d.number, name: d.name, matchedOn: d.matchedOn })),
    };
  }

  async create(auth: AuthContext, input: CustomerCreateInput): Promise<CustomerDetailResponse> {
    const id = await withTransaction(this.pool, async (db) => {
      const created = await this.insertNew(db, auth, input, {});
      if (input.note) await insertCustomerActivity(db, { customerId: created.id, kind: 'note', body: input.note, authorId: auth.user.id });
      if (input.property) await this.addPropertyIn(db, auth, created.id, input.property);
      return created.id;
    });
    return this.get(id);
  }

  async update(auth: AuthContext, id: string, patch: CustomerUpdateInput): Promise<CustomerDetailResponse> {
    await withTransaction(this.pool, async (db) => {
      const row = await findCustomer(db, id, { forUpdate: true });
      if (!row) throw new HttpError(404, 'Customer not found.');
      const fields: Partial<Record<CustomerField, unknown>> = {};
      const changes: Record<string, { from: unknown; to: unknown }> = {};

      if (patch.ownerUserId !== undefined && patch.ownerUserId !== row.owner_user_id) {
        const to = patch.ownerUserId ? await this.checkOwner(db, patch.ownerUserId) : null;
        fields.ownerUserId = patch.ownerUserId;
        changes.owner = { from: row.owner_name, to: to?.fullName ?? null };
      }
      if (patch.sourceId !== undefined && patch.sourceId !== row.source_id) {
        const to = patch.sourceId ? await this.checkSource(db, patch.sourceId) : null;
        fields.sourceId = patch.sourceId;
        changes.source = { from: row.source_name, to: to?.name ?? null };
      }

      const current: Partial<Record<CustomerField, unknown>> = {
        kind: row.kind,
        name: row.name,
        companyName: row.company_name,
        email: row.email,
        phone: row.phone,
        secondaryPhone: row.secondary_phone,
        preferredContact: row.preferred_contact,
        billingAddress: row.billing_address,
        status: row.status,
      };
      for (const field of Object.keys(current) as CustomerField[]) {
        const next = (patch as Record<string, unknown>)[field];
        if (next === undefined || next === current[field]) continue;
        fields[field] = next;
        changes[field] = { from: current[field], to: next };
      }

      const final = { ...current, ...fields };
      const errors: Record<string, string> = {};
      if (!final.email && !final.phone) errors.email = 'Keep an email address or a phone number.';
      if (final.kind === 'business' && !final.companyName) errors.companyName = 'Enter the business name.';
      if (Object.keys(errors).length) throw new HttpError(422, REVIEW, errors);

      if (!Object.keys(fields).length) return;
      await updateCustomer(db, id, fields);
      await insertCustomerActivity(db, { customerId: id, kind: 'updated', authorId: auth.user.id, details: { changes } });
    });
    return this.get(id);
  }

  async logActivity(auth: AuthContext, id: string, input: { kind: 'note' | 'call' | 'email' | 'meeting'; body: string; occurredAt?: string }) {
    if (input.occurredAt && new Date(input.occurredAt).getTime() > Date.now() + 5 * 60_000) {
      throw new HttpError(422, REVIEW, { occurredAt: "Activities can't be in the future." });
    }
    await withTransaction(this.pool, async (db) => {
      const row = await findCustomer(db, id, { forUpdate: true });
      if (!row) throw new HttpError(404, 'Customer not found.');
      await insertCustomerActivity(db, { customerId: id, kind: input.kind, body: input.body, authorId: auth.user.id, occurredAt: input.occurredAt });
      await touchCustomer(db, id);
    });
    return this.get(id);
  }

  async addProperty(auth: AuthContext, customerId: string, input: PropertyInput): Promise<CustomerDetailResponse> {
    await withTransaction(this.pool, async (db) => {
      const row = await findCustomer(db, customerId, { forUpdate: true });
      if (!row) throw new HttpError(404, 'Customer not found.');
      await this.addPropertyIn(db, auth, customerId, input);
      await touchCustomer(db, customerId);
    });
    return this.get(customerId);
  }

  async updateProperty(auth: AuthContext, customerId: string, propertyId: string, patch: PropertyUpdate): Promise<CustomerDetailResponse> {
    await withTransaction(this.pool, async (db) => {
      const customer = await findCustomer(db, customerId, { forUpdate: true });
      const row = customer ? await findProperty(db, propertyId, { forUpdate: true }) : null;
      if (!customer || !row || row.customer_id !== customerId) throw new HttpError(404, 'Property not found.');

      const current: Record<PropertyField, unknown> = {
        label: row.label,
        addressLine1: row.address_line1,
        addressLine2: row.address_line2,
        city: row.city,
        state: row.state,
        postalCode: row.postal_code,
        accessNotes: row.access_notes,
        maintenancePlan: row.maintenance_plan,
        maintenanceSince: row.maintenance_since,
        isPrimary: row.is_primary,
        archived: row.archived,
      };
      const fields: Partial<Record<PropertyField, unknown>> = {};
      for (const field of Object.keys(current) as PropertyField[]) {
        const next = (patch as Record<string, unknown>)[field];
        if (next !== undefined && next !== current[field]) fields[field] = next;
      }
      const archived = (fields.archived ?? row.archived) as boolean;
      if (archived && fields.isPrimary === true) throw new HttpError(422, REVIEW, { isPrimary: 'An archived property cannot be the primary one.' });
      // Archiving the primary property hands the role to the oldest remaining one.
      const promoteAnother = archived && row.is_primary;
      if (archived) fields.isPrimary = false;
      if (fields.maintenancePlan === 'none' && patch.maintenanceSince === undefined) fields.maintenanceSince = null;
      for (const k of Object.keys(fields) as PropertyField[]) if (fields[k] === current[k]) delete fields[k];
      if (!Object.keys(fields).length) return;

      if (fields.isPrimary === true) await clearPrimary(db, customerId, propertyId);
      await updateProperty(db, propertyId, fields);
      if (promoteAnother) {
        await db.query(
          `UPDATE properties SET is_primary = true, updated_at = now()
            WHERE id = (SELECT id FROM properties WHERE customer_id = $1 AND NOT archived AND id <> $2 ORDER BY created_at, id LIMIT 1)`,
          [customerId, propertyId],
        );
      }
      const changes = Object.fromEntries(Object.keys(fields).map((k) => [k, { from: current[k as PropertyField], to: fields[k as PropertyField] }]));
      const after = (await findProperty(db, propertyId))!;
      await insertCustomerActivity(db, {
        customerId,
        kind: 'property_updated',
        authorId: auth.user.id,
        details: { propertyId, address: propertyAddress(after), changes },
      });
      await touchCustomer(db, customerId);
    });
    return this.get(customerId);
  }

  /**
   * Links a lead to an existing customer or a new one (prefilled by the
   * dashboard from the lead), and optionally to one of its properties.
   */
  async convertLead(auth: AuthContext, leadId: string, input: ConvertLeadInput): Promise<LeadDetailResponse> {
    if (input.opportunity && !hasPermission(auth.user.role, 'pipeline:write')) {
      throw new HttpError(403, "You don't have permission to add leads to the sales pipeline.");
    }
    await withTransaction(this.pool, async (db) => {
      const lead = await findLead(db, leadId, { forUpdate: true });
      if (!lead) throw new HttpError(404, 'Lead not found.');
      if (lead.customer_id) {
        throw new HttpError(409, `This lead is already linked to customer ${customerNumber(lead.customer_number!)}.`);
      }

      let customer: { id: string; number: number; isNew: boolean };
      if (input.customerId) {
        const existing = await findCustomer(db, input.customerId, { forUpdate: true });
        if (!existing) throw new HttpError(422, REVIEW, { customerId: 'Choose a customer.' });
        if (existing.status === 'archived') throw new HttpError(422, REVIEW, { customerId: 'That customer is archived. Restore them first.' });
        customer = { id: existing.id, number: existing.number, isNew: false };
      } else {
        // Defaults: the lead's source and owner (if they can still own customers), else whoever converts it.
        const leadOwnerOk = lead.owner_user_id ? (await listAssignees(db, CUSTOMER_OWNER_ROLES, lead.owner_user_id)).length > 0 : false;
        const created = await this.insertNew(db, auth, input.customer!, {
          sourceId: lead.source_id,
          ownerUserId: leadOwnerOk ? lead.owner_user_id : auth.user.id,
          via: { leadId },
        });
        customer = { ...created, isNew: true };
      }

      let property: PropertyRow | null = null;
      if (input.propertyId) {
        property = await findProperty(db, input.propertyId);
        if (!property || property.customer_id !== customer.id || property.archived) {
          throw new HttpError(422, REVIEW, { propertyId: "Choose one of this customer's properties." });
        }
      } else if (input.property) {
        property = await this.addPropertyIn(db, auth, customer.id, input.property);
      }

      await db.query('UPDATE leads SET customer_id = $2, property_id = $3, updated_at = now() WHERE id = $1', [leadId, customer.id, property?.id ?? null]);
      await insertActivity(db, {
        leadId,
        kind: 'converted',
        authorId: auth.user.id,
        details: {
          customerId: customer.id,
          customerNumber: customer.number,
          newCustomer: customer.isNew,
          ...(property ? { propertyId: property.id, address: propertyAddress(property) } : {}),
        },
      });
      await insertCustomerActivity(db, {
        customerId: customer.id,
        kind: 'lead_linked',
        authorId: auth.user.id,
        details: { leadId, leadName: lead.name, service: lead.renovation_type, ...(property ? { address: propertyAddress(property) } : {}) },
      });
      await touchCustomer(db, customer.id);

      // Optionally into the pipeline, in the same transaction.
      if (input.opportunity) {
        await this.pipeline.createIn(db, auth, { ...input.opportunity, customerId: customer.id, leadId, propertyId: property?.id ?? null });
      }
    });
    return this.leads.get(leadId);
  }

  // ---------------------------------------------------------------------------

  private async insertNew(
    db: Db,
    auth: AuthContext,
    input: Omit<CustomerCreateInput, 'note' | 'property'>,
    defaults: { sourceId?: string; ownerUserId?: string | null; via?: { leadId: string } },
  ): Promise<{ id: string; number: number }> {
    if (input.kind === 'business' && !input.companyName) throw new HttpError(422, REVIEW, { companyName: 'Enter the business name.' });
    const ownerUserId = input.ownerUserId === undefined ? (defaults.ownerUserId ?? auth.user.id) : input.ownerUserId;
    if (ownerUserId && input.ownerUserId !== undefined) await this.checkOwner(db, ownerUserId);
    const sourceId = input.sourceId === undefined ? (defaults.sourceId ?? null) : input.sourceId;
    if (sourceId && input.sourceId !== undefined) await this.checkSource(db, sourceId);

    const created = await insertCustomer(db, {
      kind: input.kind,
      name: input.name,
      companyName: input.companyName ?? null,
      email: input.email ?? null,
      phone: input.phone ?? null,
      secondaryPhone: input.secondaryPhone ?? null,
      preferredContact: input.preferredContact ?? null,
      billingAddress: input.billingAddress ?? null,
      ownerUserId,
      sourceId,
      createdBy: auth.user.id,
    });
    await insertCustomerActivity(db, {
      customerId: created.id,
      kind: 'created',
      authorId: auth.user.id,
      details: defaults.via ? { via: 'lead', leadId: defaults.via.leadId } : { via: 'staff' },
    });
    return created;
  }

  private async addPropertyIn(db: Db, auth: AuthContext, customerId: string, input: PropertyInput): Promise<PropertyRow> {
    // The first property becomes the primary one unless the caller says otherwise.
    const primaryExists = await hasPrimary(db, customerId);
    const isPrimary = input.isPrimary ?? !primaryExists;
    if (isPrimary && primaryExists) await clearPrimary(db, customerId);
    const row = await insertProperty(db, customerId, {
      label: input.label ?? null,
      addressLine1: input.addressLine1,
      addressLine2: input.addressLine2 ?? null,
      city: input.city,
      state: input.state,
      postalCode: input.postalCode ?? null,
      accessNotes: input.accessNotes ?? null,
      maintenancePlan: input.maintenancePlan,
      maintenanceSince: input.maintenancePlan === 'none' ? null : (input.maintenanceSince ?? null),
      isPrimary,
    });
    await insertCustomerActivity(db, {
      customerId,
      kind: 'property_added',
      authorId: auth.user.id,
      details: { propertyId: row.id, address: propertyAddress(row), label: row.label, maintenancePlan: row.maintenance_plan },
    });
    return row;
  }

  private async checkOwner(db: Db, userId: string) {
    const [person] = await listAssignees(db, CUSTOMER_OWNER_ROLES, userId);
    if (!person) throw new HttpError(422, REVIEW, { ownerUserId: 'Choose someone who can work with customers.' });
    return person;
  }

  private async checkSource(db: Db, sourceId: string) {
    const source = await findSource(db, sourceId);
    if (!source) throw new HttpError(422, REVIEW, { sourceId: 'Choose a source.' });
    return source;
  }
}

export type { CustomerRow };
