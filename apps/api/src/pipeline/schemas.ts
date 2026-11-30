import { z } from 'zod';
import { LOGGABLE_ACTIVITY_KINDS, LOST_REASONS } from '@velluto/shared';

const uuid = z.uuid({ error: 'Invalid id.' });

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `Use at most ${max} characters.`)
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .optional();

/** Whole cents, up to $1 billion. */
const cents = z
  .number({ error: 'Enter an amount.' })
  .int('Use whole cents.')
  .min(0, "The value can't be negative.")
  .max(100_000_000_000, 'That value is too large.');

const stageName = z.string().trim().min(1, 'Enter a name.').max(60, 'Use at most 60 characters.');
const probability = z.number({ error: 'Enter a percentage.' }).int('Use a whole number.').min(0, 'Use 0 to 100.').max(100, 'Use 0 to 100.');

export const stageCreateSchema = z.object({ name: stageName, probability }).strict();

export const stageUpdateSchema = z
  .object({ name: stageName.optional(), probability: probability.optional(), active: z.boolean().optional() })
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update.' });

export const stageOrderSchema = z.object({ stageIds: z.array(uuid).min(1).max(50) }).strict();

const opportunityFields = {
  title: z.string().trim().min(1, 'Enter a title, e.g. "Kitchen remodel".').max(140, 'Use at most 140 characters.'),
  service: optionalText(120),
  propertyId: uuid.nullable().optional(),
  stageId: uuid.optional(),
  valueCents: cents.nullable().optional(),
  expectedCloseOn: z.iso.date({ error: 'Enter a valid date.' }).nullable().optional(),
  ownerUserId: uuid.nullable().optional(),
};

/** Opportunity details as sent with a lead conversion (customer, property and lead come from the conversion). */
const { propertyId: _propertyId, ...conversionFields } = opportunityFields;
export const conversionOpportunitySchema = z.object({ ...conversionFields, note: optionalText(4000) }).strict();
export type ConversionOpportunityInput = z.infer<typeof conversionOpportunitySchema>;

export const opportunityCreateSchema = z
  .object({ ...opportunityFields, customerId: uuid, leadId: uuid.optional(), note: optionalText(4000) })
  .strict();
export type OpportunityCreateInput = z.infer<typeof opportunityCreateSchema>;

export const opportunityUpdateSchema = z
  .object({
    ...opportunityFields,
    title: opportunityFields.title.optional(),
    status: z.enum(['open', 'won', 'lost']).optional(),
    lostReason: z.enum(LOST_REASONS, { error: 'Choose why it was lost.' }).optional(),
    outcomeNote: optionalText(2000),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update.' });
export type OpportunityUpdateInput = z.infer<typeof opportunityUpdateSchema>;

export const opportunityActivitySchema = z
  .object({
    kind: z.enum(LOGGABLE_ACTIVITY_KINDS, { error: 'Choose note, call, email or meeting.' }),
    body: z.string().trim().min(1, 'Write a few words about it.').max(4000),
    occurredAt: z.iso.datetime({ offset: true }).optional(),
  })
  .strict();

export const opportunityListSchema = z.object({
  status: z.enum(['open', 'won', 'lost', 'closed', 'all']).default('open'),
  stage: uuid.optional(),
  owner: z.union([z.literal('me'), z.literal('unassigned'), uuid]).optional(),
  customer: uuid.optional(),
  closing: z.enum(['overdue', 'this_month', 'next_30_days']).optional(),
  q: z.string().trim().max(100).optional(),
  sort: z.enum(['close_date', 'value', 'recent', 'updated']).default('close_date'),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});
export type OpportunityListQuery = z.infer<typeof opportunityListSchema>;

export const boardQuerySchema = z.object({ owner: z.union([z.literal('me'), uuid]).optional() });

export const resultsQuerySchema = z.object({ from: z.iso.date().optional(), to: z.iso.date().optional() });
