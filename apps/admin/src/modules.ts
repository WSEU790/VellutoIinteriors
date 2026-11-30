import {
  CalendarDays,
  ChartLine,
  FileText,
  FolderOpen,
  Hammer,
  Inbox,
  LayoutDashboard,
  Megaphone,
  MessagesSquare,
  Settings,
  SquareKanban,
  Users,
  Wallet,
  type LucideIcon,
} from 'lucide-react';
import type { Permission } from '@velluto/shared';

/**
 * The dashboard's module registry: one entry per business module, in the
 * order agreed for the platform. Navigation, routes and the roadmap grid are
 * all generated from this list. When a module is built, set `status` to
 * 'available' and give it its own route component.
 */

export const MODULE_GROUPS = ['Overview', 'Sales', 'Operations', 'Engagement', 'Insights', 'Administration'] as const;
export type ModuleGroup = (typeof MODULE_GROUPS)[number];

export interface ModuleDef {
  /** 1–13, as numbered in the platform specification. */
  number: number;
  id: string;
  label: string;
  /** Route path relative to /admin; '' is the dashboard home. */
  path: string;
  group: ModuleGroup;
  icon: LucideIcon;
  summary: string;
  capabilities: string[];
  /** Roadmap milestone that delivers the module (docs/ROADMAP.md). */
  milestone: number;
  status: 'planned' | 'available';
  /** Hidden from navigation for roles without this permission (or any of these). */
  permission?: Permission | Permission[];
}

export const modules: ModuleDef[] = [
  {
    number: 1,
    id: 'dashboard',
    label: 'Dashboard',
    path: '',
    group: 'Overview',
    icon: LayoutDashboard,
    summary: 'The day at a glance: what needs attention, what is booked and what is owed.',
    capabilities: [
      "Today's follow-ups, consultations and installations",
      'New leads, open estimates and active projects',
      'Deposits and progress payments due',
      'Alerts for overdue tasks and balances',
    ],
    milestone: 12,
    status: 'planned',
  },
  {
    number: 2,
    id: 'leads',
    label: 'Lead Management',
    path: 'leads',
    group: 'Sales',
    icon: Inbox,
    summary: 'Every enquiry in one inbox, from first contact to qualified opportunity.',
    capabilities: [
      'Website consultation requests arrive automatically, photos included',
      'Status, owner, next follow-up and a full activity history',
      'Source and campaign recorded on every lead',
      'Convert a qualified lead into a customer and opportunity (with Customers, Milestone 4)',
    ],
    milestone: 3,
    status: 'available',
    permission: 'leads:read',
  },
  {
    number: 3,
    id: 'customers',
    label: 'Customer Management',
    path: 'customers',
    group: 'Sales',
    icon: Users,
    summary: 'A complete record of every client, property and interaction.',
    capabilities: [
      'Customers with one or more properties',
      'Full history: leads, estimates, projects, payments and messages',
      'Duplicate detection by email and phone',
      'Enrolment in property maintenance programmes',
    ],
    milestone: 4,
    status: 'available',
    permission: 'customers:read',
  },
  {
    number: 4,
    id: 'pipeline',
    label: 'Sales Pipeline',
    path: 'pipeline',
    group: 'Sales',
    icon: SquareKanban,
    summary: 'Opportunities by stage, with value and expected close date.',
    capabilities: [
      'Stages from consultation and design through estimate to won or lost',
      'Board and list views with weighted pipeline value',
      'Win and loss reasons to improve close rates',
    ],
    milestone: 5,
    status: 'available',
    permission: 'pipeline:read',
  },
  {
    number: 5,
    id: 'estimates',
    label: 'Estimates & Proposals',
    path: 'estimates',
    group: 'Sales',
    icon: FileText,
    summary: 'Accurate estimates and polished proposals for cabinetry, kitchens, baths and renovations.',
    capabilities: [
      'Line items from a service catalogue: cabinetry, countertops, installation and labour',
      'Options, allowances and versioned revisions',
      'Branded, printable proposals with recorded client acceptance',
      'Accepted proposals create the project and its payment schedule',
    ],
    milestone: 6,
    status: 'available',
    permission: 'estimates:read',
  },
  {
    number: 6,
    id: 'projects',
    label: 'Project Management',
    path: 'projects',
    group: 'Operations',
    icon: Hammer,
    summary: 'Every job from signed proposal to final walkthrough.',
    capabilities: [
      'Projects created from accepted estimates, with the accepted scope and payment schedule',
      'Milestones, tasks, installation visits and crew assignments',
      'Materials, vendors and change orders approved on record',
      'Payments, job costs, profitability, punch list and completion sign-off',
    ],
    milestone: 7,
    status: 'available',
    permission: ['projects:read', 'projects:field'],
  },
  {
    number: 7,
    id: 'payments',
    label: 'Payments & Deposits',
    path: 'payments',
    group: 'Operations',
    icon: Wallet,
    summary: 'Invoices, payments and balances for every project.',
    capabilities: [
      'Deposit, progress and final invoices from each project\'s billing schedule',
      'Payments applied to invoices, with numbered receipts',
      'Outstanding and overdue balances by age',
      'Branded customer statements',
    ],
    milestone: 8,
    status: 'available',
    permission: 'invoices:read',
  },
  {
    number: 8,
    id: 'schedule',
    label: 'Scheduling & Tasks',
    path: 'schedule',
    group: 'Operations',
    icon: CalendarDays,
    summary: 'Consultations, site visits, installations and to-dos on one calendar.',
    capabilities: [
      'Calendar of consultations, measurements and installations',
      'Tasks with owners, due dates and reminders',
      'Crew availability at a glance',
    ],
    milestone: 9,
    status: 'planned',
  },
  {
    number: 9,
    id: 'communication',
    label: 'Customer Communication',
    path: 'communication',
    group: 'Engagement',
    icon: MessagesSquare,
    summary: 'Every call, meeting, note and email attached to the right customer.',
    capabilities: [
      'Log calls, meetings and notes on any record',
      "Email from the business's own mailbox, with templates",
      'Complete conversation history per customer',
    ],
    milestone: 11,
    status: 'planned',
  },
  {
    number: 10,
    id: 'files',
    label: 'Files & Documents',
    path: 'files',
    group: 'Operations',
    icon: FolderOpen,
    summary: 'Photos, drawings, contracts and invoices, organised by customer and project.',
    capabilities: [
      'Uploads per customer and project',
      'Before-and-after galleries that can feed the website portfolio',
      'Access controlled by role',
    ],
    milestone: 10,
    status: 'planned',
  },
  {
    number: 11,
    id: 'marketing',
    label: 'Marketing & Lead Sources',
    path: 'marketing',
    group: 'Engagement',
    icon: Megaphone,
    summary: 'Know which channels bring the best clients.',
    capabilities: [
      'Lead sources: website, referral, Instagram, Google, showroom, repeat client',
      'Campaigns with spend, tracked automatically from website links',
      'Cost per lead and return on marketing spend',
    ],
    milestone: 3,
    status: 'available',
    permission: 'marketing:read',
  },
  {
    number: 12,
    id: 'analytics',
    label: 'Business Analytics',
    path: 'analytics',
    group: 'Insights',
    icon: ChartLine,
    summary: 'The numbers behind the business.',
    capabilities: [
      'Revenue booked, collected and outstanding',
      'Pipeline value and conversion by stage',
      'Lead-source return and project profitability',
    ],
    milestone: 12,
    status: 'planned',
  },
  {
    number: 13,
    id: 'settings',
    label: 'Settings & Users',
    path: 'settings',
    group: 'Administration',
    icon: Settings,
    summary: 'Who can do what, and how the business is configured.',
    capabilities: [
      'Staff accounts with roles and permissions',
      'Invitation and password-reset links, so nobody shares passwords',
      'Audit log of sign-ins and account changes',
      'Business profile, tax rates, payment terms and service catalogue (with later modules)',
    ],
    milestone: 2,
    status: 'available',
  },
];

export function moduleForPath(pathname: string): ModuleDef | undefined {
  const first = pathname.replace(/^\/+/, '').split('/')[0] ?? '';
  return modules.find((m) => m.path === first);
}
