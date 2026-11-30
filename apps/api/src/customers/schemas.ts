import { z } from 'zod';
import { CUSTOMER_KINDS, LOGGABLE_ACTIVITY_KINDS, MAINTENANCE_PLANS, PREFERRED_CONTACTS } from '@velluto/shared';
import { conversionOpportunitySchema } from '../pipeline/schemas.js';

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `Use at most ${max} characters.`)
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .optional();

const email = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .refine((v) => v === '' || z.email().safeParse(v).success, 'Enter a valid email address.')
  .transform((v) => (v === '' ? null : v))
  .nullable()
  .optional();

const phone = z
  .string()
  .trim()
  .max(40)
  .refine((v) => v === '' || v.replace(/\D/g, '').length >= 7, 'Enter a phone number with area code.')
  .transform((v) => (v === '' ? null : v))
  .nullable()
  .optional();

const uuid = z.uuid({ error: 'Invalid id.' });

export const propertySchema = z
  .object({
    label: optionalText(80),
    addressLine1: z.string().trim().min(1, 'Enter the street address.').max(200),
    addressLine2: optionalText(200),
    city: z.string().trim().min(1, 'Enter the city.').max(100),
    state: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{2}$/, 'Use the two-letter state code, e.g. FL.')
      .default('FL'),
    postalCode: z
      .string()
      .trim()
      .refine((v) => v === '' || /^\d{5}(-\d{4})?$/.test(v), 'Enter a 5-digit ZIP code.')
      .transform((v) => (v === '' ? null : v))
      .nullable()
      .optional(),
    accessNotes: optionalText(2000),
    maintenancePlan: z.enum(MAINTENANCE_PLANS).default('none'),
    maintenanceSince: z.iso.date({ error: 'Enter a valid date.' }).nullable().optional(),
    isPrimary: z.boolean().optional(),
  })
  .strict();
export type PropertyInput = z.infer<typeof propertySchema>;

export const propertyUpdateSchema = propertySchema
  .partial()
  .extend({ archived: z.boolean().optional(), state: propertySchema.shape.state.unwrap().optional(), maintenancePlan: z.enum(MAINTENANCE_PLANS).optional() })
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update.' });
export type PropertyUpdate = z.infer<typeof propertyUpdateSchema>;

const customerFields = {
  kind: z.enum(CUSTOMER_KINDS).default('individual'),
  name: z.string().trim().min(1, 'Enter a name.').max(120, 'Use at most 120 characters.'),
  companyName: optionalText(120),
  email,
  phone,
  secondaryPhone: phone,
  preferredContact: z.enum(PREFERRED_CONTACTS).nullable().optional(),
  billingAddress: optionalText(400),
  ownerUserId: uuid.nullable().optional(),
  sourceId: uuid.nullable().optional(),
};

const needsContact = (v: { email?: string | null; phone?: string | null }) => !!(v.email || v.phone);

export const customerCreateSchema = z
  .object({ ...customerFields, note: optionalText(4000), property: propertySchema.optional() })
  .strict()
  .refine(needsContact, { message: 'Enter an email address or a phone number.', path: ['email'] });
export type CustomerCreateInput = z.infer<typeof customerCreateSchema>;

export const customerUpdateSchema = z
  .object({ ...customerFields, kind: z.enum(CUSTOMER_KINDS).optional(), name: customerFields.name.optional(), status: z.enum(['active', 'archived']).optional() })
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update.' });
export type CustomerUpdateInput = z.infer<typeof customerUpdateSchema>;

export const customerActivitySchema = z
  .object({
    kind: z.enum(LOGGABLE_ACTIVITY_KINDS, { error: 'Choose note, call, email or meeting.' }),
    body: z.string().trim().min(1, 'Write a few words about it.').max(4000),
    occurredAt: z.iso.datetime({ offset: true }).optional(),
  })
  .strict();

export const customerListSchema = z.object({
  q: z.string().trim().max(100).optional(),
  status: z.enum(['active', 'archived', 'all']).default('active'),
  plan: z.enum(['any', ...MAINTENANCE_PLANS.filter((p) => p !== 'none')]).optional(),
  sort: z.enum(['name', 'recent']).default('name'),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});
export type CustomerListQuery = z.infer<typeof customerListSchema>;

export const matchesQuerySchema = z.object({
  email: z.string().trim().toLowerCase().max(254).optional(),
  phone: z.string().trim().max(40).optional(),
  exclude: uuid.optional(),
});

/** Link a lead to an existing customer (customerId) or a new one (customer), and optionally a property. */
export const convertLeadSchema = z
  .object({
    customerId: uuid.optional(),
    customer: z
      .object({ ...customerFields })
      .strict()
      .refine(needsContact, { message: 'Enter an email address or a phone number.', path: ['email'] })
      .optional(),
    propertyId: uuid.optional(),
    property: propertySchema.optional(),
    /** Also add the lead to the sales pipeline (docs/PIPELINE.md). */
    opportunity: conversionOpportunitySchema.optional(),
  })
  .strict()
  .refine((v) => !!v.customerId !== !!v.customer, { message: 'Choose an existing customer or enter a new one.', path: ['customerId'] })
  .refine((v) => !(v.propertyId && v.property), { message: 'Choose an existing property or enter a new one, not both.', path: ['propertyId'] });
export type ConvertLeadInput = z.infer<typeof convertLeadSchema>;
