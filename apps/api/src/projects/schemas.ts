import { z } from 'zod';
import {
  APPROVAL_METHODS,
  CHANGE_ORDER_BILLING,
  COST_CATEGORIES,
  LINE_KINDS,
  MATERIAL_STATUSES,
  MEMBER_ROLES,
  PAYMENT_METHODS,
  PROJECT_LIMITS,
  PROJECT_STATUSES,
  REFERENCE_KINDS,
  SCHEDULE_STATUSES,
  TASK_KINDS,
  TASK_STATUSES,
  UPDATE_KINDS,
  VENDOR_KINDS,
  parseQuantity,
} from '@velluto/shared';

const uuid = z.uuid({ error: 'Invalid id.' });

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `Use at most ${max} characters.`)
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .optional();

const requiredText = (max: number, message: string) => z.string({ error: message }).trim().min(1, message).max(max, `Use at most ${max} characters.`);

const day = z.iso.date({ error: 'Enter a valid date.' });
const optionalDay = day.nullable().optional();
const instant = z.iso.datetime({ offset: true, error: 'Enter a valid date and time.' });

const cents = (min: number, max: number) =>
  z
    .number({ error: 'Enter an amount.' })
    .int('Use whole cents.')
    .min(min, min === 0 ? "Amounts can't be negative." : min > 0 ? 'Enter an amount above zero.' : 'That amount is too large.')
    .max(max, 'That amount is too large.');

const quantity = z
  .string({ error: 'Enter a quantity.' })
  .trim()
  .refine((q) => parseQuantity(q) !== null, 'Enter a quantity above zero, with up to three decimals.');

const reason = (message: string, max = 500) => requiredText(max, message);

// ---------------------------------------------------------------------------
// Projects
// ---------------------------------------------------------------------------

export const projectListSchema = z.object({
  status: z.enum(['active', 'completed', 'cancelled', 'all', ...PROJECT_STATUSES]).default('active'),
  q: z.string().trim().max(100).optional(),
  mine: z.enum(['true', 'false']).optional(),
  customer: uuid.optional(),
  opportunity: uuid.optional(),
  estimate: uuid.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
export type ProjectListQuery = z.infer<typeof projectListSchema>;

const dateRange = <T extends { startOn?: string | null; targetCompletionOn?: string | null }>(v: T) =>
  !v.startOn || !v.targetCompletionOn || v.targetCompletionOn >= v.startOn;
const dateRangeError = { message: 'The target completion date must be on or after the start date.', path: ['targetCompletionOn'] };

export const projectCreateSchema = z
  .object({
    estimateId: uuid,
    title: optionalText(140),
    projectManagerUserId: uuid.nullable().optional(),
    startOn: optionalDay,
    targetCompletionOn: optionalDay,
    /** Needed for a second project from the same estimate (projects:manage). */
    authorizeDuplicate: z.object({ reason: reason('Say why another project is needed for this estimate.') }).strict().optional(),
  })
  .strict()
  .refine(dateRange, dateRangeError);
export type ProjectCreateInput = z.infer<typeof projectCreateSchema>;

export const projectUpdateSchema = z
  .object({
    title: requiredText(140, 'Enter a project title.'),
    projectManagerUserId: uuid.nullable(),
    propertyId: uuid.nullable(),
    startOn: day.nullable(),
    targetCompletionOn: day.nullable(),
    notes: optionalText(4000),
  })
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update.' })
  .refine(dateRange, dateRangeError);
export type ProjectUpdateInput = z.infer<typeof projectUpdateSchema>;

export const projectStatusSchema = z.object({ status: z.enum(PROJECT_STATUSES, { error: 'Choose a status.' }) }).strict();
export const reasonSchema = (message: string) => z.object({ reason: reason(message) }).strict();

export const completeSchema = z
  .object({
    signedBy: requiredText(120, "Enter who signed off the final walkthrough."),
    signedOn: day,
    note: optionalText(2000),
  })
  .strict();
export type CompleteInput = z.infer<typeof completeSchema>;

// ---------------------------------------------------------------------------
// Team, milestones, tasks and schedule
// ---------------------------------------------------------------------------

export const memberSchema = z.object({ userId: uuid, role: z.enum(MEMBER_ROLES, { error: 'Choose a role.' }) }).strict();
export type MemberInput = z.infer<typeof memberSchema>;

export const milestoneCreateSchema = z.object({ title: requiredText(140, 'Name the milestone.'), dueOn: optionalDay }).strict();
export const milestoneUpdateSchema = z
  .object({ title: requiredText(140, 'Name the milestone.'), dueOn: day.nullable(), completed: z.boolean(), position: z.number().int().min(0).max(1000) })
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update.' });
export type MilestoneUpdateInput = z.infer<typeof milestoneUpdateSchema>;

const taskFields = {
  title: requiredText(200, 'Describe the task.'),
  description: optionalText(2000),
  location: optionalText(120),
  assigneeUserId: uuid.nullable().optional(),
  milestoneId: uuid.nullable().optional(),
  dueOn: optionalDay,
};
export const taskCreateSchema = z.object({ kind: z.enum(TASK_KINDS).default('task'), ...taskFields }).strict();
export type TaskCreateInput = z.infer<typeof taskCreateSchema>;
export const taskUpdateSchema = z
  .object({ ...taskFields, status: z.enum(TASK_STATUSES, { error: 'Choose a status.' }) })
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update.' });
export type TaskUpdateInput = z.infer<typeof taskUpdateSchema>;

/** A project manager's decision on a punch item submitted by field crew. */
export const taskReviewSchema = z
  .object({
    decision: z.enum(['approve', 'reject'], { error: 'Approve or reject the item.' }),
    reason: optionalText(500),
    assigneeUserId: uuid.nullable().optional(),
  })
  .strict()
  .refine((v) => v.decision === 'approve' || !!v.reason, { message: 'Say why the item is rejected.', path: ['reason'] });
export type TaskReviewInput = z.infer<typeof taskReviewSchema>;

const scheduleFields = {
  title: requiredText(140, 'Describe the visit.'),
  startsAt: instant,
  endsAt: instant,
  notes: optionalText(2000),
  crew: z.array(uuid).max(30).default([]),
  /** Book even though a crew member has another visit at the same time. */
  confirmOverlap: z.boolean().optional(),
};
const scheduleTimes = (v: { startsAt?: string; endsAt?: string }) => !v.startsAt || !v.endsAt || new Date(v.endsAt) > new Date(v.startsAt);
const scheduleTimesError = { message: 'The visit must end after it starts.', path: ['endsAt'] };
const scheduleLength = (v: { startsAt?: string; endsAt?: string }) =>
  !v.startsAt || !v.endsAt || new Date(v.endsAt).getTime() - new Date(v.startsAt).getTime() <= PROJECT_LIMITS.maxScheduleDays * 86_400_000;
const scheduleLengthError = { message: `A visit can last at most ${PROJECT_LIMITS.maxScheduleDays} days. Book longer work as several visits.`, path: ['endsAt'] };
export const scheduleCreateSchema = z.object(scheduleFields).strict().refine(scheduleTimes, scheduleTimesError).refine(scheduleLength, scheduleLengthError);
export type ScheduleCreateInput = z.infer<typeof scheduleCreateSchema>;
export const scheduleUpdateSchema = z
  .object({
    title: scheduleFields.title,
    startsAt: instant,
    endsAt: instant,
    notes: scheduleFields.notes,
    crew: z.array(uuid).max(30),
    status: z.enum(SCHEDULE_STATUSES),
  })
  .partial()
  .extend({ confirmOverlap: z.boolean().optional() })
  .strict()
  .refine(scheduleTimes, scheduleTimesError)
  .refine(scheduleLength, scheduleLengthError);
export type ScheduleUpdateInput = z.infer<typeof scheduleUpdateSchema>;

// ---------------------------------------------------------------------------
// Vendors and materials
// ---------------------------------------------------------------------------

const vendorFields = {
  kind: z.enum(VENDOR_KINDS, { error: 'Choose supplier, subcontractor or other.' }),
  name: requiredText(120, 'Enter the vendor name.'),
  contactName: optionalText(120),
  phone: optionalText(40),
  email: z
    .string()
    .trim()
    .toLowerCase()
    .max(254)
    .refine((v) => v === '' || z.email().safeParse(v).success, 'Enter a valid email address.')
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .optional(),
  website: optionalText(200),
  notes: optionalText(2000),
};
export const vendorCreateSchema = z.object(vendorFields).strict();
export type VendorCreateInput = z.infer<typeof vendorCreateSchema>;
export const vendorUpdateSchema = z
  .object(vendorFields)
  .partial()
  .extend({ active: z.boolean().optional() })
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update.' });
export type VendorUpdateInput = z.infer<typeof vendorUpdateSchema>;
export const vendorListSchema = z.object({ q: z.string().trim().max(100).optional(), includeInactive: z.enum(['true', 'false']).optional() });

const materialFields = {
  description: requiredText(200, 'Describe the material.'),
  quantity,
  unit: requiredText(20, 'Enter a unit, e.g. each, sq ft.'),
  vendorId: uuid.nullable().optional(),
  scopeItemId: uuid.nullable().optional(),
  status: z.enum(MATERIAL_STATUSES).default('to_order'),
  poNumber: optionalText(60),
  orderedOn: optionalDay,
  expectedOn: optionalDay,
  receivedOn: optionalDay,
  expectedCostCents: cents(0, PROJECT_LIMITS.maxAmountCents).nullable().optional(),
  notes: optionalText(2000),
};
export const materialCreateSchema = z.object(materialFields).strict();
export type MaterialCreateInput = z.infer<typeof materialCreateSchema>;
export const materialUpdateSchema = z
  .object({ ...materialFields, status: z.enum(MATERIAL_STATUSES) })
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update.' });
export type MaterialUpdateInput = z.infer<typeof materialUpdateSchema>;

// ---------------------------------------------------------------------------
// Change orders
// ---------------------------------------------------------------------------

export const changeOrderCreateSchema = z.object({ title: optionalText(140) }).strict();

const changeOrderLineSchema = z
  .object({
    kind: z.enum(LINE_KINDS),
    name: requiredText(140, 'Describe the line.'),
    description: optionalText(2000),
    quantity,
    unit: requiredText(20, 'Enter a unit.'),
    unitPriceCents: z
      .number({ error: 'Enter a price.' })
      .int('Use whole cents.')
      .min(-PROJECT_LIMITS.maxUnitPriceCents, 'That amount is too large.')
      .max(PROJECT_LIMITS.maxUnitPriceCents, 'That amount is too large.'),
    taxable: z.boolean(),
  })
  .strict();

export const changeOrderDraftSchema = z
  .object({
    title: requiredText(140, 'Give the change order a title.'),
    reason: optionalText(2000),
    scheduleImpactDays: z.number().int('Use whole days.').min(-365).max(365).default(0),
    taxRateBp: z.number({ error: 'Enter a tax rate.' }).int().min(0, 'Use a rate between 0% and 25%.').max(PROJECT_LIMITS.maxTaxRateBp, 'Use a rate between 0% and 25%.'),
    billing: z.enum(CHANGE_ORDER_BILLING),
    lines: z.array(changeOrderLineSchema).max(PROJECT_LIMITS.maxChangeOrderLines, `Use at most ${PROJECT_LIMITS.maxChangeOrderLines} lines.`),
  })
  .strict();
export type ChangeOrderDraftInput = z.infer<typeof changeOrderDraftSchema>;

export const approveSchema = z
  .object({
    signerName: requiredText(120, 'Enter who approved the change order.'),
    method: z.enum(APPROVAL_METHODS, { error: 'Choose how it was approved.' }),
    decidedAt: instant.optional(),
    note: optionalText(2000),
  })
  .strict();
export type ApproveInput = z.infer<typeof approveSchema>;

export const rejectSchema = z
  .object({ reason: reason('Say why the customer rejected it.', 1000), decidedAt: instant.optional(), note: optionalText(2000) })
  .strict();
export type RejectInput = z.infer<typeof rejectSchema>;

// ---------------------------------------------------------------------------
// Money
// ---------------------------------------------------------------------------

export const paymentItemUpdateSchema = z
  .object({ dueOn: day.nullable(), milestoneId: uuid.nullable() })
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update.' });
export type PaymentItemUpdateInput = z.infer<typeof paymentItemUpdateSchema>;

export const paymentSchema = z
  .object({
    paymentItemId: uuid.nullable().optional(),
    /** Apply it to this invoice first; any rest goes to the oldest open invoices (Milestone 8). */
    invoiceId: uuid.nullable().optional(),
    receivedOn: day,
    amountCents: cents(1, PROJECT_LIMITS.maxAmountCents),
    method: z.enum(PAYMENT_METHODS, { error: 'Choose how it was paid.' }),
    reference: optionalText(80),
    note: optionalText(1000),
    /** Record it even though it is more than what is outstanding. */
    confirmOverpayment: z.boolean().optional(),
  })
  .strict();
export type PaymentInput = z.infer<typeof paymentSchema>;

export const budgetSchema = z
  .object({
    budgets: z
      .array(z.object({ category: z.enum(COST_CATEGORIES), budgetCents: cents(0, PROJECT_LIMITS.maxAmountCents).nullable() }).strict())
      .max(COST_CATEGORIES.length)
      .refine((b) => new Set(b.map((x) => x.category)).size === b.length, 'List each category once.'),
  })
  .strict();
export type BudgetInput = z.infer<typeof budgetSchema>;

export const costSchema = z
  .object({
    category: z.enum(COST_CATEGORIES, { error: 'Choose a category.' }),
    incurredOn: day,
    vendorId: uuid.nullable().optional(),
    materialId: uuid.nullable().optional(),
    description: requiredText(200, 'Describe the cost.'),
    reference: optionalText(80),
    amountCents: cents(-PROJECT_LIMITS.maxAmountCents, PROJECT_LIMITS.maxAmountCents).refine((v) => v !== 0, 'Enter an amount (negative for a vendor credit).'),
  })
  .strict();
export type CostInput = z.infer<typeof costSchema>;

// ---------------------------------------------------------------------------
// Progress
// ---------------------------------------------------------------------------

export const updateSchema = z
  .object({
    kind: z.enum(UPDATE_KINDS).default('update'),
    body: requiredText(4000, 'Write the update.'),
    occurredAt: instant.optional(),
    references: z
      .array(
        z
          .object({
            kind: z.enum(REFERENCE_KINDS),
            title: requiredText(140, 'Name the link.'),
            url: z
              .string()
              .trim()
              .max(2000)
              .refine((u) => /^https?:\/\/\S+$/.test(u), 'Enter a full link starting with https://'),
          })
          .strict(),
      )
      .max(PROJECT_LIMITS.maxReferencesPerUpdate, `Attach at most ${PROJECT_LIMITS.maxReferencesPerUpdate} links.`)
      .default([]),
  })
  .strict();
export type UpdateInput = z.infer<typeof updateSchema>;

export const reportSchema = z.object({ status: z.enum(['active', 'completed', 'all']).default('all') });
