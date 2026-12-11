import { Hono } from "npm:hono";
import { cors } from "npm:hono/cors";
import { logger } from "npm:hono/logger";
import { createClient } from "npm:@supabase/supabase-js";
import * as kv from "./kv_store.ts";
import { z } from "npm:zod@3.23.8";

const app = new Hono();

// Initialize Supabase client
const supabase = createClient(
  Deno.env.get('SUPABASE_URL') ?? '',
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
);

type AppRole = "admin" | "team_lead" | "user";

const URL_PROTOCOLS = new Set(["http:", "https:"]);
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RANGE_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)\s*-\s*([01]\d|2[0-3]):([0-5]\d)$/;
const TIME_OF_DAY_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;

const HttpUrlSchema = z
  .string()
  .trim()
  .url("Valid URL is required")
  .refine((value) => {
    try {
      const parsed = new URL(value);
      return URL_PROTOCOLS.has(parsed.protocol);
    } catch {
      return false;
    }
  }, "URL must use http or https");

const OptionalHttpUrlSchema = z
  .string()
  .optional()
  .default("")
  .transform((value) => value.trim())
  .refine((value) => value === "" || HttpUrlSchema.safeParse(value).success, "Valid URL is required");

const OptionalDateStringSchema = z
  .string()
  .optional()
  .default("")
  .refine((value) => value === "" || DATE_PATTERN.test(value), "Date must use YYYY-MM-DD format");

const RequiredDateStringSchema = z
  .string()
  .trim()
  .refine((value) => DATE_PATTERN.test(value), "Date must use YYYY-MM-DD format");

const ProjectReferenceLinkSchema = z.object({
  id: z.string().optional(),
  label: z.string().min(1, "Link label is required"),
  url: HttpUrlSchema,
  note: z.string().optional().default(""),
  sortOrder: z.number().int().min(0).optional(),
});

const ProjectNoteSchema = z.object({
  id: z.string().optional(),
  body: z.string().min(1, "Note cannot be empty"),
  createdBy: z.string().optional().default(""),
  createdByName: z.string().optional().default(""),
  createdAt: z.string().optional(),
});

const ProjectPayloadSchema = z.object({
  projectName: z.string().min(1, "Project name is required"),
  client: z.string().min(1, "Client is required"),
  projectType: z.enum(["proposal", "project"]),
  proposalStage: z.enum(["Draft", "Design", "Pricing", "Review", "Submitted", "Negotiation", "Won", "Lost"]).optional().default("Draft"),
  description: z.string().optional().default(""),
  driveLink: OptionalHttpUrlSchema,
  purchaseOrderNo: z.string().trim().max(200).optional().default(""),
  salesType: z.string().trim().max(120).optional().default(""),
  projectMonth: z.string().trim().max(20).optional().default(""),
  accountManager: z.string().min(1, "Account Manager is required"),
  techAssignedIds: z.array(z.string()).optional().default([]),
  visibleTeams: z.array(z.string()).optional().default([]),
  team: z.string().optional().default(""),
  amount: z.number().min(0, "Amount cannot be negative"),
  startDate: OptionalDateStringSchema,
  targetEndDate: OptionalDateStringSchema,
  priority: z.enum(["Low", "Medium", "High", "Critical"]),
  status: z.enum(["Not Started", "In Progress", "On Hold", "Completed", "Cancelled"]),
  riskLevel: z.enum(["Low", "Medium", "High"]),
  progress: z.number().int().min(0).max(100),
  referenceLinks: z.array(ProjectReferenceLinkSchema).optional().default([]),
  notes: z.array(ProjectNoteSchema).optional().default([]),
});

const ProjectNotePayloadSchema = z.object({
  note: z.string().trim().min(1, "Note cannot be empty").max(2000, "Note is too long"),
});

const EwsProductPayloadSchema = z.object({
  brand: z.string().trim().min(1).max(200),
  model: z.string().trim().min(1).max(300),
  partNumber: z.string().max(200).optional().default(""),
  quantity: z.number().finite().nullable().optional(),
  unit: z.string().max(50).optional().default(""),
  sheetName: z.string().max(100).optional().default(""),
  rowNumber: z.number().int().min(1).max(1_000_000),
});

const EwsPayloadSchema = z.object({
  fileName: z.string().trim().min(1).max(255).refine((value) => value.toLowerCase().endsWith(".xlsx"), "Only .xlsx workbooks are supported"),
  mimeType: z.literal("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
  fileBase64: z.string().min(1).max(5_600_000).regex(/^[A-Za-z0-9+/]+={0,2}$/, "Workbook data must be base64 encoded"),
  products: z.array(EwsProductPayloadSchema).max(2_000).default([]),
});

const TaskPayloadSchema = z.object({
  projectId: z.string().min(1, "Project is required"),
  title: z.string().min(1, "Task title is required"),
  taskId: z.string().optional().default(""),
  description: z.string().optional().default(""),
  assignedTo: z.string().optional().default(""),
  requestedBy: z.string().optional().default(""),
  priority: z.enum(["Low", "Medium", "High", "Critical"]),
  status: z.enum(["Not Started", "In Progress", "Pending", "Completed", "Blocked"]),
  startDate: OptionalDateStringSchema,
  dueDate: OptionalDateStringSchema,
  progress: z.number().int().min(0).max(100),
  dependencies: z.string().optional().default(""),
  notes: z.string().optional().default(""),
  referenceLink: z.string().optional().default(""),
  visibleUserIds: z.array(z.string()).optional().default([]),
});

const AdminCreateUserSchema = z.object({
  email: z.string().email(),
  password: z.string().min(6),
  fullName: z.string().min(1),
  role: z.enum(["admin", "team_lead", "user"]).default("user"),
  isActive: z.boolean().default(true),
});

const AdminUpdateUserSchema = z.object({
  fullName: z.string().min(1).optional(),
  role: z.enum(["admin", "team_lead", "user"]).optional(),
  isActive: z.boolean().optional(),
});

const TeamPayloadSchema = z.object({
  name: z.string().trim().min(1, "Team name is required").max(100, "Team name is too long"),
  description: z.string().optional().default(""),
});

const TeamMembersPayloadSchema = z.object({
  memberIds: z.array(z.string()).default([]),
});

const AvSchedulePayloadSchema = z.object({
  date: RequiredDateStringSchema,
  whereabouts: z
    .string()
    .optional()
    .default("")
    .transform((value) => value.trim())
    .refine((value) => value === "" || TIME_RANGE_PATTERN.test(value), "Schedule time must use HH:mm-HH:mm"),
  workMode: z.enum(["In Office", "WFH"]),
  note: z.string().optional().default(""),
});

const QuotaTargetPayloadSchema = z.object({
  amount: z.number().min(0).max(1_000_000_000_000),
});

const UserProfileUpdateSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    password: z.string().min(6).max(128).optional(),
  })
  .refine((value) => Boolean(value.name || value.password), {
    message: "At least one profile field is required",
  });

const DEFAULT_APP_SETTINGS = {
  organizationName: "Digital Audio Visual Management",
  dashboardSubtitle: "(DAV)",
  timezone: "Asia/Manila",
  defaultCurrency: "PHP" as "PHP" | "USD" | "EUR",
  dateFormat: "YYYY-MM-DD" as "YYYY-MM-DD" | "MMM dd, yyyy" | "dd/MM/yyyy",
  weekStartsOn: "monday" as "monday" | "sunday",
  defaultProjectVisibility: "team_only" as "team_only" | "all_teams",
  enableTaskDueReminders: true,
  reminderLeadDays: 3,
  enableDailySummary: false,
  dailySummaryTime: "09:00",
  tabAccess: {
    dashboard: [] as string[],
    projects: [] as string[],
    quota: [] as string[],
    tasks: [] as string[],
    tickets_dashboard: [] as string[],
    tickets_my: [] as string[],
    tickets_queue: [] as string[],
    tickets_sla: [] as string[],
    tickets_settings: [] as string[],
    av_schedule: ["av"],
    users: [] as string[],
    team_settings: [] as string[],
    workspace_settings: [] as string[],
  },
};

const DEFAULT_USER_SETTINGS = {
  preferredTheme: "system" as "system" | "light" | "dark",
  themePreset: "default" as "default" | "ocean" | "forest" | "sunset" | "slate",
  backgroundPreset: "clean" as "clean" | "soft-grid" | "mesh" | "dots" | "waves",
  timezone: "Asia/Manila",
  dateFormat: "YYYY-MM-DD" as "YYYY-MM-DD" | "MMM dd, yyyy" | "dd/MM/yyyy",
  emailNotificationsEnabled: true,
  taskReminderEmailEnabled: true,
  dailySummaryEmailEnabled: false,
};

const TabAccessSchema = z.object({
  dashboard: z.array(z.string()).default(DEFAULT_APP_SETTINGS.tabAccess.dashboard),
  projects: z.array(z.string()).default(DEFAULT_APP_SETTINGS.tabAccess.projects),
  quota: z.array(z.string()).default(DEFAULT_APP_SETTINGS.tabAccess.quota),
  tasks: z.array(z.string()).default(DEFAULT_APP_SETTINGS.tabAccess.tasks),
  tickets_dashboard: z.array(z.string()).default(DEFAULT_APP_SETTINGS.tabAccess.tickets_dashboard),
  tickets_my: z.array(z.string()).default(DEFAULT_APP_SETTINGS.tabAccess.tickets_my),
  tickets_queue: z.array(z.string()).default(DEFAULT_APP_SETTINGS.tabAccess.tickets_queue),
  tickets_sla: z.array(z.string()).default(DEFAULT_APP_SETTINGS.tabAccess.tickets_sla),
  tickets_settings: z.array(z.string()).default(DEFAULT_APP_SETTINGS.tabAccess.tickets_settings),
  av_schedule: z.array(z.string()).default(DEFAULT_APP_SETTINGS.tabAccess.av_schedule),
  users: z.array(z.string()).default(DEFAULT_APP_SETTINGS.tabAccess.users),
  team_settings: z.array(z.string()).default(DEFAULT_APP_SETTINGS.tabAccess.team_settings),
  workspace_settings: z.array(z.string()).default(DEFAULT_APP_SETTINGS.tabAccess.workspace_settings),
});

const AppSettingsPayloadSchema = z.object({
  organizationName: z.string().trim().min(1).max(120).default(DEFAULT_APP_SETTINGS.organizationName),
  dashboardSubtitle: z.string().trim().min(1).max(160).default(DEFAULT_APP_SETTINGS.dashboardSubtitle),
  timezone: z.string().trim().min(1).max(80).default(DEFAULT_APP_SETTINGS.timezone),
  defaultCurrency: z.enum(["PHP", "USD", "EUR"]).default(DEFAULT_APP_SETTINGS.defaultCurrency),
  dateFormat: z.enum(["YYYY-MM-DD", "MMM dd, yyyy", "dd/MM/yyyy"]).default(DEFAULT_APP_SETTINGS.dateFormat),
  weekStartsOn: z.enum(["monday", "sunday"]).default(DEFAULT_APP_SETTINGS.weekStartsOn),
  defaultProjectVisibility: z.enum(["team_only", "all_teams"]).default(DEFAULT_APP_SETTINGS.defaultProjectVisibility),
  enableTaskDueReminders: z.boolean().default(DEFAULT_APP_SETTINGS.enableTaskDueReminders),
  reminderLeadDays: z.number().int().min(1).max(30).default(DEFAULT_APP_SETTINGS.reminderLeadDays),
  enableDailySummary: z.boolean().default(DEFAULT_APP_SETTINGS.enableDailySummary),
  dailySummaryTime: z
    .string()
    .trim()
    .refine((value) => TIME_OF_DAY_PATTERN.test(value), "Daily summary time must use HH:mm format")
    .default(DEFAULT_APP_SETTINGS.dailySummaryTime),
  tabAccess: TabAccessSchema.default(DEFAULT_APP_SETTINGS.tabAccess),
});

const AppSettingsStorageSchema = AppSettingsPayloadSchema.extend({
  updatedAt: z.string().optional().default(() => new Date().toISOString()),
  updatedBy: z.string().optional().default(""),
});

const UserSettingsPayloadSchema = z.object({
  preferredTheme: z.enum(["system", "light", "dark"]).default(DEFAULT_USER_SETTINGS.preferredTheme),
  themePreset: z.enum(["default", "ocean", "forest", "sunset", "slate"]).default(DEFAULT_USER_SETTINGS.themePreset),
  backgroundPreset: z.enum(["clean", "soft-grid", "mesh", "dots", "waves"]).default(DEFAULT_USER_SETTINGS.backgroundPreset),
  timezone: z.string().trim().min(1).max(80).default(DEFAULT_USER_SETTINGS.timezone),
  dateFormat: z.enum(["YYYY-MM-DD", "MMM dd, yyyy", "dd/MM/yyyy"]).default(DEFAULT_USER_SETTINGS.dateFormat),
  emailNotificationsEnabled: z.boolean().default(DEFAULT_USER_SETTINGS.emailNotificationsEnabled),
  taskReminderEmailEnabled: z.boolean().default(DEFAULT_USER_SETTINGS.taskReminderEmailEnabled),
  dailySummaryEmailEnabled: z.boolean().default(DEFAULT_USER_SETTINGS.dailySummaryEmailEnabled),
});

const UserSettingsStorageSchema = UserSettingsPayloadSchema.extend({
  updatedAt: z.string().optional().default(() => new Date().toISOString()),
});

const TicketPrioritySchema = z.enum(["Low", "Medium", "High", "Critical"]);
const TicketImpactSchema = z.enum(["Low", "Medium", "High"]);
const TicketUrgencySchema = z.enum(["Low", "Medium", "High"]);
const TicketStatusSchema = z.enum([
  "Open",
  "Assigned",
  "In Progress",
  "Pending User",
  "Pending Vendor",
  "Resolved",
  "Closed",
  "Cancelled",
]);
const TicketSourceSchema = z.enum(["Portal", "Email", "Phone", "Walk-in", "API"]);
const TicketCommentVisibilitySchema = z.enum(["public", "internal"]);
const TicketSlaStatusSchema = z.enum(["On Track", "At Risk", "Breached", "Paused", "Completed"]);

const TicketAttachmentSchema = z.object({
  id: z.string().optional(),
  name: z.string().trim().min(1).max(255),
  url: z.string().trim().url(),
  mimeType: z.string().optional().default(""),
  size: z.number().min(0).optional(),
  uploadedBy: z.string().optional().default(""),
  uploadedAt: z.string().optional(),
});

const TicketCommentPayloadSchema = z.object({
  visibility: TicketCommentVisibilitySchema.default("public"),
  message: z.string().trim().min(1).max(5000),
  attachments: z.array(TicketAttachmentSchema).optional().default([]),
});

const TicketCreatePayloadSchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().min(1).max(10000),
  address: z.string().trim().max(300).optional().default(""),
  soNumber: z.string().trim().max(80).optional().default(""),
  category: z.string().trim().min(1).max(100),
  subcategory: z.string().trim().max(120).optional().default(""),
  priority: TicketPrioritySchema.default("Medium"),
  impact: TicketImpactSchema.default("Medium"),
  urgency: TicketUrgencySchema.default("Medium"),
  source: TicketSourceSchema.default("Portal"),
  assignedAgentId: z.string().optional().default(""),
  assignedGroup: z.string().optional().default(""),
  dueDate: z.string().optional().default(""),
  attachments: z.array(TicketAttachmentSchema).optional().default([]),
});

const TicketUpdatePayloadSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().trim().min(1).max(10000).optional(),
  address: z.string().trim().max(300).optional(),
  soNumber: z.string().trim().max(80).optional(),
  category: z.string().trim().min(1).max(100).optional(),
  subcategory: z.string().trim().max(120).optional(),
  priority: TicketPrioritySchema.optional(),
  impact: TicketImpactSchema.optional(),
  urgency: TicketUrgencySchema.optional(),
  status: TicketStatusSchema.optional(),
  assignedAgentId: z.string().optional(),
  assignedGroup: z.string().optional(),
  dueDate: z.string().optional(),
  attachments: z.array(TicketAttachmentSchema).optional(),
});

const TicketSlaRuleSchema = z.object({
  firstResponseMinutes: z.number().int().min(1).max(14 * 24 * 60),
  resolutionMinutes: z.number().int().min(1).max(60 * 24 * 60),
  businessDays: z.boolean().default(false),
});

const TicketSettingsSchema = z.object({
  categories: z.array(
    z.object({
      id: z.string().optional(),
      name: z.string().trim().min(1).max(100),
      subcategories: z.array(z.string().trim().min(1).max(120)).default([]),
      isActive: z.boolean().default(true),
    }),
  ).default([]),
  slaRules: z.object({
    Low: TicketSlaRuleSchema,
    Medium: TicketSlaRuleSchema,
    High: TicketSlaRuleSchema,
    Critical: TicketSlaRuleSchema,
  }),
});

const DEFAULT_TICKET_SETTINGS = {
  categories: [
    {
      id: "cat-software",
      name: "Software",
      subcategories: ["Installation", "Bug", "Account Access", "License"],
      isActive: true,
    },
    {
      id: "cat-hardware",
      name: "Hardware",
      subcategories: ["Laptop", "Desktop", "Printer", "Peripheral"],
      isActive: true,
    },
    {
      id: "cat-network",
      name: "Network",
      subcategories: ["VPN", "Wi-Fi", "LAN", "Firewall"],
      isActive: true,
    },
    {
      id: "cat-service-request",
      name: "Service Request",
      subcategories: ["New User", "Access Request", "Change Request"],
      isActive: true,
    },
  ],
  slaRules: {
    Critical: { firstResponseMinutes: 15, resolutionMinutes: 4 * 60, businessDays: false },
    High: { firstResponseMinutes: 60, resolutionMinutes: 8 * 60, businessDays: false },
    Medium: { firstResponseMinutes: 4 * 60, resolutionMinutes: 2 * 24 * 60, businessDays: true },
    Low: { firstResponseMinutes: 8 * 60, resolutionMinutes: 5 * 24 * 60, businessDays: true },
  },
};

const TICKET_PENDING_STATUSES = new Set(["Pending User", "Pending Vendor"]);
const TICKET_ACTIVE_STATUSES = new Set(["Assigned", "In Progress"]);
const TICKET_STATUS_TRANSITIONS: Record<string, string[]> = {
  Open: ["Assigned", "In Progress", "Pending User", "Pending Vendor", "Resolved", "Cancelled"],
  Assigned: ["In Progress", "Pending User", "Pending Vendor", "Resolved", "Cancelled"],
  "In Progress": ["Assigned", "Pending User", "Pending Vendor", "Resolved", "Cancelled"],
  "Pending User": ["Assigned", "In Progress", "Resolved", "Cancelled"],
  "Pending Vendor": ["Assigned", "In Progress", "Resolved", "Cancelled"],
  Resolved: ["Closed", "Assigned", "In Progress"],
  Closed: [],
  Cancelled: [],
};

function normalizeDate(value: unknown): string {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  return DATE_PATTERN.test(trimmed) ? trimmed : "";
}

function normalizeProjectType(value: unknown): "proposal" | "project" {
  if (typeof value !== "string") return "project";
  const normalized = value.trim().toLowerCase();
  if (normalized === "proposal") return "proposal";
  return "project";
}

function normalizeScheduleTime(value: unknown): string {
  if (typeof value !== "string") return "";
  const compact = value.trim().replace(/\s+/g, "");
  if (!compact) return "";
  const match = compact.match(TIME_RANGE_PATTERN);
  if (!match) return "";
  const start = `${match[1]}:${match[2]}`;
  const end = `${match[3]}:${match[4]}`;
  return `${start}-${end}`;
}

function sanitizeHttpUrl(value: unknown): string {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    if (!URL_PROTOCOLS.has(parsed.protocol)) return "";
    return parsed.toString();
  } catch {
    return "";
  }
}

function normalizeStringArray(values: unknown[]): string[] {
  const unique = new Set<string>();
  for (const value of values) {
    if (typeof value !== "string") continue;
    const trimmed = value.trim();
    if (!trimmed) continue;
    unique.add(trimmed);
  }
  return Array.from(unique);
}

const NEW_USERS_TEAM_NAME = "New Users";
const DEFAULT_TEAMS = ["AV", "Project Manager", NEW_USERS_TEAM_NAME];
const DEFAULT_TEAM_NAME_SET = new Set(
  DEFAULT_TEAMS.map((team) => normalizeTeamName(team).toLowerCase()),
);

function normalizeTeamName(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.trim().replace(/\s+/g, " ");
}

function isDefaultTeamName(value: unknown): boolean {
  const normalized = normalizeTeamName(value).toLowerCase();
  if (!normalized) return false;
  return DEFAULT_TEAM_NAME_SET.has(normalized);
}

const getRoleFromUser = (user: any): AppRole => {
  if (user?.user_metadata?.role === "admin") return "admin";
  if (user?.user_metadata?.role === "team_lead") return "team_lead";
  return "user";
};

function normalizeRole(value: unknown): AppRole {
  if (value === "admin" || value === "team_lead" || value === "user") return value;
  return "user";
}

function normalizeUserMetadataTeams(metadata: any): string[] {
  return normalizeStringArray([
    ...(Array.isArray(metadata?.teams) ? metadata.teams : []),
    typeof metadata?.team === "string" ? metadata.team : "",
  ]);
}

function withDefaultTeamMetadata(baseMetadata: any, role: AppRole) {
  if (role === "admin") {
    return {
      ...(baseMetadata || {}),
      role,
      teams: [],
      team: "",
    };
  }

  const existingTeams = normalizeUserMetadataTeams(baseMetadata);
  const teams = existingTeams.length > 0 ? existingTeams : [NEW_USERS_TEAM_NAME];
  return {
    ...(baseMetadata || {}),
    role,
    teams,
    team: teams[0] || NEW_USERS_TEAM_NAME,
  };
}

const isUserActive = (user: any): boolean =>
  user?.user_metadata?.isActive !== false;

const getUserTeams = (user: any): string[] => {
  const teams = normalizeStringArray([
    ...(Array.isArray(user?.user_metadata?.teams) ? user.user_metadata.teams : []),
    typeof user?.user_metadata?.team === "string" ? user.user_metadata.team : "",
  ]);
  if (teams.length > 0) return teams;
  return user?.user_metadata?.role === "admin" ? [] : [NEW_USERS_TEAM_NAME];
};

function resolveUserName(userId: string, directory: Record<string, string>, fallback = ""): string {
  if (!userId) return fallback;
  return directory[userId] || fallback || userId;
}

async function buildUserDirectory(includeInactive = false): Promise<Record<string, string>> {
  const directory: Record<string, string> = {};
  const usersResult = await supabase.auth.admin.listUsers({ page: 1, perPage: 1000 });
  if (usersResult.error) return directory;

  for (const user of usersResult.data.users || []) {
    if (!includeInactive && user.user_metadata?.isActive === false) continue;
    directory[user.id] = user.user_metadata?.name || user.email || "User";
  }

  return directory;
}

let userDirectoryCache: { directory: Record<string, string>; expiresAt: number } | null = null;
let userDirectoryInFlight: Promise<Record<string, string>> | null = null;
let userDirectoryGeneration = 0;
const USER_DIRECTORY_CACHE_TTL_MS = 30_000;

function invalidateUserDirectoryCache() {
  userDirectoryGeneration += 1;
  userDirectoryCache = null;
  userDirectoryInFlight = null;
}

async function getUserDirectoryFast(timeoutMs = 2500): Promise<Record<string, string>> {
  if (userDirectoryCache && userDirectoryCache.expiresAt > Date.now()) {
    return userDirectoryCache.directory;
  }

  if (!userDirectoryInFlight) {
    const generation = userDirectoryGeneration;
    let loadPromise: Promise<Record<string, string>>;
    loadPromise = buildUserDirectory(false)
      .then((directory) => {
        if (generation === userDirectoryGeneration && Object.keys(directory).length > 0) {
          userDirectoryCache = {
            directory,
            expiresAt: Date.now() + USER_DIRECTORY_CACHE_TTL_MS,
          };
        }
        return directory;
      })
      .catch(() => ({}))
      .finally(() => {
        if (userDirectoryInFlight === loadPromise) userDirectoryInFlight = null;
      });
    userDirectoryInFlight = loadPromise;
  }

  let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
  try {
    const directory = await Promise.race([
      userDirectoryInFlight,
      new Promise<Record<string, string> | null>((resolve) => {
        timeoutHandle = setTimeout(() => resolve(null), timeoutMs);
      }),
    ]);
    return directory || userDirectoryCache?.directory || {};
  } catch {
    return userDirectoryCache?.directory || {};
  } finally {
    if (timeoutHandle) clearTimeout(timeoutHandle);
  }
}

async function appendProjectActivity(projectId: string, user: any, action: string, detail: string) {
  const key = `project-activity:${projectId}`;
  const stored = unwrapStoredValue(await kv.get(key));
  const events = Array.isArray(stored?.events) ? stored.events : [];
  const actorName = user.user_metadata?.name || user.email || "User";
  const event = {
    id: crypto.randomUUID(),
    action,
    detail,
    actorId: user.id,
    actorName,
    createdAt: new Date().toISOString(),
  };
  await kv.set(key, { projectId, events: [...events, event].slice(-100) });
  return event;
}

async function listAuthUsers(includeInactive = false): Promise<any[]> {
  const usersResult = await supabase.auth.admin.listUsers({ page: 1, perPage: 1000 });
  if (usersResult.error) return [];
  const users = usersResult.data.users || [];
  if (includeInactive) return users;
  return users.filter((authUser) => authUser.user_metadata?.isActive !== false);
}

const normalizeProjectForStorage = (project: any, userId: string) => {
  const techAssignedIds = normalizeStringArray(Array.isArray(project.techAssignedIds) ? project.techAssignedIds : []);
  const team = typeof project.team === "string" ? project.team.trim() : "";
  const visibleTeams = normalizeStringArray([
    ...(Array.isArray(project.visibleTeams) ? project.visibleTeams : []),
    team,
  ]);
  const links = Array.isArray(project.referenceLinks) ? project.referenceLinks : [];
  const notes = Array.isArray(project.notes) ? project.notes : [];

  const referenceLinks = links
    .map((link: any, index: number) => ({
      id: typeof link?.id === "string" && link.id.trim() ? link.id.trim() : crypto.randomUUID(),
      label: typeof link?.label === "string" ? link.label.trim() : "",
      url: sanitizeHttpUrl(link?.url),
      note: typeof link?.note === "string" ? link.note.trim() : "",
      sortOrder: typeof link?.sortOrder === "number" ? link.sortOrder : index,
    }))
    .filter((link: any) => link.label && link.url)
    .sort((a: any, b: any) => a.sortOrder - b.sortOrder)
    .map((link: any, index: number) => ({ ...link, sortOrder: index }));

  const normalizedNotes = notes
    .map((entry: any) => ({
      id: typeof entry?.id === "string" && entry.id.trim() ? entry.id.trim() : crypto.randomUUID(),
      body: typeof entry?.body === "string" ? entry.body.trim() : "",
      createdBy: typeof entry?.createdBy === "string" ? entry.createdBy.trim() : userId,
      createdByName: typeof entry?.createdByName === "string" ? entry.createdByName.trim() : "",
      createdAt: typeof entry?.createdAt === "string" ? entry.createdAt : new Date().toISOString(),
    }))
    .filter((entry: any) => entry.body.length > 0);

  return {
    project_name: project.projectName.trim(),
    client: project.client.trim(),
    project_type: normalizeProjectType(project.projectType),
    proposal_stage: project.proposalStage || "Draft",
    description: project.description?.trim() || "",
    drive_link: sanitizeHttpUrl(project.driveLink),
    purchaseOrderNo: typeof project.purchaseOrderNo === "string" ? project.purchaseOrderNo.trim() : "",
    salesType: typeof project.salesType === "string" ? project.salesType.trim() : "",
    projectMonth: typeof project.projectMonth === "string" ? project.projectMonth.trim() : "",
    account_manager: project.accountManager.trim(),
    tech_assigned: techAssignedIds,
    visible_teams: visibleTeams,
    team,
    amount: Math.max(0, Number(project.amount) || 0),
    start_date: normalizeDate(project.startDate),
    target_end_date: normalizeDate(project.targetEndDate),
    priority: project.priority,
    status: project.status,
    risk_level: project.riskLevel,
    progress: Math.max(0, Math.min(100, Math.round(project.progress || 0))),
    reference_links: referenceLinks,
    notes: normalizedNotes,
  };
};

const normalizeTaskForStorage = (task: any) => ({
  projectId: task.projectId.trim(),
  title: task.title.trim(),
  taskId: typeof task.taskId === "string" ? task.taskId.trim() : "",
  description: task.description?.trim() || "",
  assignedTo: task.assignedTo?.trim() || "",
  requestedBy: task.requestedBy?.trim() || "",
  priority: task.priority,
  status: task.status,
  startDate: normalizeDate(task.startDate),
  dueDate: normalizeDate(task.dueDate),
  progress: Math.max(0, Math.min(100, Math.round(task.progress || 0))),
  dependencies: task.dependencies?.trim() || "",
  notes: task.notes?.trim() || "",
  referenceLink: sanitizeHttpUrl(task.referenceLink),
  visibleUserIds: normalizeStringArray(Array.isArray(task.visibleUserIds) ? task.visibleUserIds : []),
});

function generateTaskIdentifier(tasks: any[], projectId: string): string {
  const targetProjectId = typeof projectId === "string" ? projectId.trim() : "";
  const existingIds = new Set(
    tasks
      .filter((task) => task?.projectId === targetProjectId)
      .map((task) => (typeof task?.taskId === "string" ? task.taskId.trim().toUpperCase() : ""))
      .filter(Boolean),
  );

  let maxSuffix = 0;
  for (const taskId of existingIds) {
    const match = taskId.match(/(\d+)$/);
    if (!match) continue;
    const numeric = Number(match[1]);
    if (Number.isFinite(numeric)) {
      maxSuffix = Math.max(maxSuffix, numeric);
    }
  }

  let next = maxSuffix + 1;
  while (true) {
    const candidate = `TASK-${String(next).padStart(3, "0")}`;
    if (!existingIds.has(candidate.toUpperCase())) {
      return candidate;
    }
    next += 1;
  }
}

const normalizeTeamForStorage = (team: any, userId: string) => ({
  name: normalizeTeamName(team.name),
  description: typeof team.description === "string" ? team.description.trim() : "",
  createdBy: typeof team.createdBy === "string" ? team.createdBy : userId,
  createdAt: typeof team.createdAt === "string" ? team.createdAt : new Date().toISOString(),
  updatedAt: new Date().toISOString(),
});

function getProjectTeams(project: any): string[] {
  return normalizeStringArray([
    ...(Array.isArray(project?.visibleTeams) ? project.visibleTeams : []),
    ...(Array.isArray(project?.visible_teams) ? project.visible_teams : []),
    typeof project?.team === "string" ? project.team : "",
  ]);
}

async function resolveTeamMemberIds(project: any): Promise<string[]> {
  try {
    const projectTeams = getProjectTeams(project);
    if (projectTeams.length === 0) return [];

    const users = await listAuthUsers(false);
    const memberIds = users
      .filter((authUser) => getUserTeams(authUser).some((team) => projectTeams.includes(team)))
      .map((authUser) => authUser.id);
    return normalizeStringArray(memberIds);
  } catch (error) {
    console.error("Resolve team member ids error:", error);
    return [];
  }
}

const canViewProject = (project: any, user: any, role: AppRole) => {
  if (role === "admin" || role === "team_lead") return true;
  const userId = typeof user?.id === "string" ? user.id : "";
  const visibleTeams: string[] = Array.isArray(project.visibleTeams) ? project.visibleTeams : [];
  const techAssignedIds: string[] = Array.isArray(project.techAssignedIds) ? project.techAssignedIds : [];
  const userTeams = getUserTeams(user);
  const hasTeamAccess =
    visibleTeams.length > 0 &&
    visibleTeams.some((team) => userTeams.includes(team));

  return (
    project.createdBy === userId ||
    project.userId === userId ||
    techAssignedIds.includes(userId) ||
    hasTeamAccess
  );
};

const canCreateProject = (role: AppRole) =>
  role === "admin" || role === "team_lead" || role === "user";

const canEditProject = (project: any, user: any, role: AppRole) => {
  if (role === "admin") return true;
  if (!canViewProject(project, user, role)) return false;
  if (role === "team_lead" || role === "user") return true;
  return false;
};

const canDeleteProject = (project: any, user: any, role: AppRole) =>
  canEditProject(project, user, role);

const canViewTask = (task: any, project: any, user: any, role: AppRole) => {
  if (!canViewProject(project, user, role)) return false;
  if (role === "admin" || role === "team_lead") return true;
  const userId = typeof user?.id === "string" ? user.id : "";
  const userTeams = getUserTeams(user);
  const projectTeams = getProjectTeams(project);
  const sharesProjectTeam = projectTeams.some((team) => userTeams.includes(team));

  const taskVisibleUserIds: string[] = Array.isArray(task.visibleUserIds) ? task.visibleUserIds : [];
  if (taskVisibleUserIds.length === 0) return true;

  return (
    sharesProjectTeam ||
    taskVisibleUserIds.includes(userId) ||
    task.assignedTo === userId ||
    task.requestedBy === userId ||
    task.createdBy === userId
  );
};

const canCreateTask = (role: AppRole) =>
  role === "admin" || role === "team_lead" || role === "user";

const canEditTask = (task: any, project: any, user: any, role: AppRole) => {
  if (role === "admin") return true;
  if (!canViewTask(task, project, user, role)) return false;
  if (role === "team_lead" || role === "user") return true;
  return false;
};

const canDeleteTask = (task: any, project: any, user: any, role: AppRole) =>
  canEditTask(task, project, user, role);

const canViewAvSchedule = (user: any, role: AppRole) => {
  if (role === "admin" || role === "team_lead") return true;
  const teams = getUserTeams(user).map((team) => normalizeTeamName(team).toLowerCase());
  return teams.includes("av");
};

const canManageAvScheduleEntry = (entry: any, user: any, role: AppRole) => {
  if (role === "admin" || role === "team_lead") return true;
  const userId = typeof user?.id === "string" ? user.id : "";
  return entry.userId === userId;
};

const canManageUsers = (role: AppRole) => role === "admin";
const canManageTeams = (role: AppRole) => role === "admin" || role === "team_lead";
const canManageSystemSettings = (role: AppRole) => role === "admin";

const PROJECT_PRIORITY_ORDER: Record<string, number> = {
  Low: 1,
  Medium: 2,
  High: 3,
  Critical: 4,
};

function getHighestProjectPriority(priorities: string[]): "Low" | "Medium" | "High" | "Critical" {
  let highest: "Low" | "Medium" | "High" | "Critical" = "Low";
  for (const value of priorities) {
    if (
      (value === "Low" || value === "Medium" || value === "High" || value === "Critical") &&
      PROJECT_PRIORITY_ORDER[value] > PROJECT_PRIORITY_ORDER[highest]
    ) {
      highest = value;
    }
  }
  return highest;
}

function buildClientGroups(projects: any[]) {
  const groups = new Map<
    string,
    {
      client: string;
      projectIds: string[];
      totalProjects: number;
      totalAmount: number;
      highestPriority: "Low" | "Medium" | "High" | "Critical";
      totalProgress: number;
    }
  >();

  for (const project of projects) {
    const client = typeof project.client === "string" && project.client.trim()
      ? project.client.trim()
      : "Unassigned Client";
    const existing = groups.get(client);
    const amount = typeof project.amount === "number" ? project.amount : Number(project.amount) || 0;
    const progress = typeof project.progress === "number" ? project.progress : Number(project.progress) || 0;
    const priority = typeof project.priority === "string" ? project.priority : "Low";

    if (!existing) {
      groups.set(client, {
        client,
        projectIds: [project.id],
        totalProjects: 1,
        totalAmount: amount,
        highestPriority: getHighestProjectPriority([priority]),
        totalProgress: progress,
      });
      continue;
    }

    existing.projectIds.push(project.id);
    existing.totalProjects += 1;
    existing.totalAmount += amount;
    existing.highestPriority = getHighestProjectPriority([existing.highestPriority, priority]);
    existing.totalProgress += progress;
  }

  return Array.from(groups.values())
    .map((group) => ({
      client: group.client,
      projectIds: group.projectIds,
      totalProjects: group.totalProjects,
      totalAmount: group.totalAmount,
      highestPriority: group.highestPriority,
      overallProgress: group.totalProjects > 0 ? Math.round(group.totalProgress / group.totalProjects) : 0,
    }))
    .sort((a, b) => a.client.localeCompare(b.client));
}

function getProjectAmount(project: any): number {
  const raw = typeof project?.amount === "number" ? project.amount : Number(project?.amount || 0);
  if (!Number.isFinite(raw)) return 0;
  return Math.max(0, raw);
}

function buildStatusCounts(projects: any[]): Record<string, number> {
  return projects.reduce((acc, project) => {
    const status = typeof project?.status === "string" && project.status.trim()
      ? project.status.trim()
      : "Unknown";
    acc[status] = (acc[status] || 0) + 1;
    return acc;
  }, {} as Record<string, number>);
}

function buildGroupedTotals(projects: any[], selector: (project: any) => string): Array<{ key: string; count: number; amount: number }> {
  const groups = new Map<string, { key: string; count: number; amount: number }>();
  for (const project of projects) {
    const key = selector(project).trim() || "Unassigned";
    const current = groups.get(key) || { key, count: 0, amount: 0 };
    current.count += 1;
    current.amount += getProjectAmount(project);
    groups.set(key, current);
  }
  return Array.from(groups.values()).sort((a, b) => b.amount - a.amount);
}

function toMonthKey(value: string): string {
  if (typeof value !== "string" || !value.trim()) return "";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return "";
  const year = parsed.getUTCFullYear();
  const month = String(parsed.getUTCMonth() + 1).padStart(2, "0");
  return `${year}-${month}`;
}

const computeTaskDerived = (task: any) => {
  if (!task?.dueDate || task.status === "Completed") {
    return { daysRemaining: null, isOverdue: false };
  }

  const dueDate = new Date(`${task.dueDate}T00:00:00Z`);
  if (Number.isNaN(dueDate.getTime())) {
    return { daysRemaining: null, isOverdue: false };
  }

  const now = new Date();
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const dayMs = 24 * 60 * 60 * 1000;
  const daysRemaining = Math.ceil((dueDate.getTime() - today.getTime()) / dayMs);

  return {
    daysRemaining,
    isOverdue: daysRemaining < 0,
  };
};

async function getAuthUser(c: any) {
  const accessToken = c.req.header('Authorization')?.split(' ')[1];
  if (!accessToken) return null;

  const authResult = await Promise.race([
    supabase.auth.getUser(accessToken),
    new Promise<{ data: { user: null }; error: Error }>((resolve) => {
      setTimeout(() => {
        resolve({
          data: { user: null },
          error: new Error("Auth lookup timeout"),
        });
      }, 3000);
    }),
  ]);

  const { data: { user }, error } = authResult;
  if (error || !user?.id) return null;
  if (!isUserActive(user)) return null;

  return user;
}

function unwrapStoredValue<T = any>(input: any): T | null {
  let current = input;
  let depth = 0;

  while (depth < 8) {
    if (current && typeof current === "object" && "value" in current) {
      current = (current as { value: unknown }).value;
      depth++;
      continue;
    }

    if (typeof current === "string") {
      try {
        current = JSON.parse(current);
        depth++;
        continue;
      } catch {
        break;
      }
    }

    break;
  }

  if (!current || typeof current !== "object") {
    return null;
  }

  return current as T;
}

function normalizeProjectRecord(project: any) {
  if (!project || typeof project !== "object") return null;
  const projectName = typeof project.project_name === "string"
    ? project.project_name.trim()
    : typeof project.projectName === "string"
    ? project.projectName.trim()
    : "";
  if (typeof project.id !== "string" || !projectName) {
    return null;
  }

  const client = typeof project.client === "string"
    ? project.client.trim()
    : typeof project.projectId === "string"
    ? project.projectId.trim()
    : "";
  const projectType = normalizeProjectType(project.project_type || project.projectType);
  const driveLink = sanitizeHttpUrl(project.drive_link || project.driveLink);
  const accountManager = typeof project.account_manager === "string"
    ? project.account_manager.trim()
    : typeof project.accountManager === "string"
    ? project.accountManager.trim()
    : typeof project.accountManagerName === "string"
    ? project.accountManagerName.trim()
    : typeof project.owner === "string"
    ? project.owner.trim()
    : "";
  const techAssignedIds = normalizeStringArray([
    ...(Array.isArray(project.techAssignedIds) ? project.techAssignedIds : []),
    ...(Array.isArray(project.tech_assigned) ? project.tech_assigned : []),
  ]);
  const visibleTeams = normalizeStringArray([
    ...(Array.isArray(project.visibleTeams) ? project.visibleTeams : []),
    ...(Array.isArray(project.visible_teams) ? project.visible_teams : []),
    typeof project.team === "string" ? project.team : "",
  ]);
  const existingReferenceLinks = Array.isArray(project.referenceLinks)
    ? project.referenceLinks
    : Array.isArray(project.reference_links)
    ? project.reference_links
    : [];

  const normalizedReferenceLinks = existingReferenceLinks
    .map((link: any, index: number) => ({
      id: typeof link?.id === "string" && link.id.trim() ? link.id.trim() : crypto.randomUUID(),
      label: typeof link?.label === "string" ? link.label.trim() : "",
      url: sanitizeHttpUrl(link?.url),
      note: typeof link?.note === "string" ? link.note.trim() : "",
      sortOrder: typeof link?.sortOrder === "number" ? link.sortOrder : index,
    }))
    .filter((link: any) => link.label && link.url)
    .sort((a: any, b: any) => a.sortOrder - b.sortOrder)
    .map((link: any, index: number) => ({ ...link, sortOrder: index }));

  if (
    normalizedReferenceLinks.length === 0 &&
    typeof project.referenceLink === "string" &&
    sanitizeHttpUrl(project.referenceLink)
  ) {
    normalizedReferenceLinks.push({
      id: crypto.randomUUID(),
      label: "Reference",
      url: sanitizeHttpUrl(project.referenceLink),
      note: "",
      sortOrder: 0,
    });
  }

  const notes = Array.isArray(project.notes)
    ? project.notes
        .map((entry: any) => ({
          id: typeof entry?.id === "string" && entry.id.trim() ? entry.id.trim() : crypto.randomUUID(),
          body: typeof entry?.body === "string" ? entry.body.trim() : "",
          createdBy: typeof entry?.createdBy === "string" ? entry.createdBy : "",
          createdByName: typeof entry?.createdByName === "string" ? entry.createdByName : "",
          createdAt: typeof entry?.createdAt === "string" ? entry.createdAt : new Date().toISOString(),
        }))
        .filter((entry: any) => entry.body.length > 0)
    : [];

  const amountRaw = typeof project.amount === "number"
    ? project.amount
    : typeof project.amount === "string"
    ? Number(project.amount)
    : 0;
  const amount = Number.isFinite(amountRaw) ? Math.max(0, amountRaw) : 0;

  return {
    ...project,
    projectName,
    client,
    projectType,
    proposalStage: ["Draft", "Design", "Pricing", "Review", "Submitted", "Negotiation", "Won", "Lost"].includes(project.proposal_stage || project.proposalStage)
      ? (project.proposal_stage || project.proposalStage)
      : "Draft",
    driveLink,
    purchaseOrderNo: typeof project.purchaseOrderNo === "string"
      ? project.purchaseOrderNo.trim()
      : typeof project.purchase_order_no === "string"
      ? project.purchase_order_no.trim()
      : "",
    salesType: typeof project.salesType === "string"
      ? project.salesType.trim()
      : typeof project.sales_type === "string"
      ? project.sales_type.trim()
      : "",
    projectMonth: typeof project.projectMonth === "string"
      ? project.projectMonth.trim()
      : typeof project.project_month === "string"
      ? project.project_month.trim()
      : "",
    accountManager,
    techAssignedIds,
    visibleTeams,
    referenceLinks: normalizedReferenceLinks,
    notes,
    team: typeof project.team === "string" ? project.team.trim() : "",
    amount,
    startDate: normalizeDate(project.start_date || project.startDate),
    targetEndDate: normalizeDate(project.target_end_date || project.targetEndDate),
    priority: typeof project.priority === "string" ? project.priority : "Medium",
    status: typeof project.status === "string" ? project.status : "Not Started",
    progress: Math.max(0, Math.min(100, Math.round(project.progress || 0))),
    riskLevel: typeof project.risk_level === "string"
      ? project.risk_level
      : (typeof project.riskLevel === "string" ? project.riskLevel : "Low"),
    createdBy: typeof project.createdBy === "string"
      ? project.createdBy
      : (typeof project.created_by === "string"
          ? project.created_by
          : (typeof project.userId === "string" ? project.userId : "")),
    createdAt: typeof project.createdAt === "string"
      ? project.createdAt
      : (typeof project.created_at === "string" ? project.created_at : new Date().toISOString()),
    updatedAt: typeof project.updatedAt === "string"
      ? project.updatedAt
      : (typeof project.updated_at === "string"
          ? project.updated_at
          : (typeof project.createdAt === "string" ? project.createdAt : new Date().toISOString())),
  };
}

function normalizeTaskRecord(task: any) {
  if (!task || typeof task !== "object") return null;
  if (typeof task.id !== "string" || typeof task.projectId !== "string" || typeof task.taskId !== "string" || typeof task.title !== "string") {
    return null;
  }

  return {
    ...task,
    description: typeof task.description === "string" ? task.description : "",
    assignedTo: typeof task.assignedTo === "string" ? task.assignedTo : "",
    requestedBy: typeof task.requestedBy === "string" ? task.requestedBy : "",
    startDate: normalizeDate(task.startDate),
    dueDate: normalizeDate(task.dueDate),
    progress: Math.max(0, Math.min(100, Math.round(task.progress || 0))),
    dependencies: typeof task.dependencies === "string" ? task.dependencies : "",
    notes: typeof task.notes === "string" ? task.notes : "",
    referenceLink: sanitizeHttpUrl(task.referenceLink),
    visibleUserIds: normalizeStringArray(Array.isArray(task.visibleUserIds) ? task.visibleUserIds : []),
    createdBy: typeof task.createdBy === "string" ? task.createdBy : (typeof task.userId === "string" ? task.userId : ""),
    createdAt: typeof task.createdAt === "string" ? task.createdAt : new Date().toISOString(),
    updatedAt: typeof task.updatedAt === "string"
      ? task.updatedAt
      : (typeof task.createdAt === "string" ? task.createdAt : new Date().toISOString()),
  };
}

function normalizeAvScheduleRecord(entry: any) {
  if (!entry || typeof entry !== "object") return null;
  if (typeof entry.id !== "string" || typeof entry.userId !== "string") return null;

  const date = normalizeDate(entry.date);
  if (!date) return null;

  const whereabouts = normalizeScheduleTime(entry.whereabouts);

  return {
    ...entry,
    id: entry.id,
    userId: entry.userId,
    date,
    whereabouts,
    workMode: entry.workMode === "WFH" ? "WFH" : "In Office",
    note: typeof entry.note === "string" ? entry.note.trim() : "",
    createdAt: typeof entry.createdAt === "string" ? entry.createdAt : new Date().toISOString(),
    updatedAt: typeof entry.updatedAt === "string"
      ? entry.updatedAt
      : (typeof entry.createdAt === "string" ? entry.createdAt : new Date().toISOString()),
  };
}

function normalizeTeamRecord(team: any) {
  if (!team || typeof team !== "object") return null;
  if (typeof team.id !== "string") return null;
  const name = normalizeTeamName(team.name);
  if (!name) return null;

  return {
    ...team,
    id: team.id,
    name,
    description: typeof team.description === "string" ? team.description : "",
    createdBy: typeof team.createdBy === "string" ? team.createdBy : "",
    createdAt: typeof team.createdAt === "string" ? team.createdAt : new Date().toISOString(),
    updatedAt: typeof team.updatedAt === "string"
      ? team.updatedAt
      : (typeof team.createdAt === "string" ? team.createdAt : new Date().toISOString()),
  };
}

function normalizeQuotaTargetRecord(raw: any) {
  const source = unwrapStoredValue(raw) ?? raw;
  if (!source || typeof source !== "object") return null;

  const userId = typeof source.userId === "string" ? source.userId : "";
  const amountRaw = typeof source.amount === "number" ? source.amount : Number(source.amount);
  const amount = Number.isFinite(amountRaw) ? Math.max(0, amountRaw) : 0;
  const updatedAt = typeof source.updatedAt === "string" ? source.updatedAt : new Date().toISOString();

  if (!userId) return null;
  return {
    userId,
    amount,
    updatedAt,
  };
}

function normalizeAppSettingsRecord(settings: any) {
  const source = unwrapStoredValue(settings) ?? settings;
  const parsed = AppSettingsStorageSchema.safeParse(source);
  if (!parsed.success) {
    return {
      ...DEFAULT_APP_SETTINGS,
      updatedAt: new Date().toISOString(),
      updatedBy: "",
    };
  }

  const tabAccess = parsed.data.tabAccess || DEFAULT_APP_SETTINGS.tabAccess;
  return {
    ...parsed.data,
    organizationName: parsed.data.organizationName === "Project Management"
      ? DEFAULT_APP_SETTINGS.organizationName
      : parsed.data.organizationName,
    dashboardSubtitle: parsed.data.dashboardSubtitle === "Project and Schedule Management"
      ? DEFAULT_APP_SETTINGS.dashboardSubtitle
      : parsed.data.dashboardSubtitle,
    tabAccess: {
      dashboard: normalizeStringArray(tabAccess.dashboard || []).map((team) => normalizeTeamName(team).toLowerCase()).filter(Boolean),
      projects: normalizeStringArray(tabAccess.projects || []).map((team) => normalizeTeamName(team).toLowerCase()).filter(Boolean),
      quota: normalizeStringArray(tabAccess.quota || []).map((team) => normalizeTeamName(team).toLowerCase()).filter(Boolean),
      tasks: normalizeStringArray(tabAccess.tasks || []).map((team) => normalizeTeamName(team).toLowerCase()).filter(Boolean),
      tickets_dashboard: normalizeStringArray(tabAccess.tickets_dashboard || []).map((team) => normalizeTeamName(team).toLowerCase()).filter(Boolean),
      tickets_my: normalizeStringArray(tabAccess.tickets_my || []).map((team) => normalizeTeamName(team).toLowerCase()).filter(Boolean),
      tickets_queue: normalizeStringArray(tabAccess.tickets_queue || []).map((team) => normalizeTeamName(team).toLowerCase()).filter(Boolean),
      tickets_sla: normalizeStringArray(tabAccess.tickets_sla || []).map((team) => normalizeTeamName(team).toLowerCase()).filter(Boolean),
      tickets_settings: normalizeStringArray(tabAccess.tickets_settings || []).map((team) => normalizeTeamName(team).toLowerCase()).filter(Boolean),
      av_schedule: normalizeStringArray(tabAccess.av_schedule || []).map((team) => normalizeTeamName(team).toLowerCase()).filter(Boolean),
      users: normalizeStringArray(tabAccess.users || []).map((team) => normalizeTeamName(team).toLowerCase()).filter(Boolean),
      team_settings: normalizeStringArray(tabAccess.team_settings || []).map((team) => normalizeTeamName(team).toLowerCase()).filter(Boolean),
      workspace_settings: normalizeStringArray(tabAccess.workspace_settings || []).map((team) => normalizeTeamName(team).toLowerCase()).filter(Boolean),
    },
  };
}

function normalizeUserSettingsRecord(settings: any) {
  const source = unwrapStoredValue(settings) ?? settings;
  const parsed = UserSettingsStorageSchema.safeParse(source);
  if (!parsed.success) {
    return {
      ...DEFAULT_USER_SETTINGS,
      updatedAt: new Date().toISOString(),
    };
  }

  return parsed.data;
}

function sanitizeText(value: unknown, max = 10000): string {
  if (typeof value !== "string") return "";
  const trimmed = value.trim().slice(0, max);
  return trimmed.replace(/[<>]/g, "");
}

function parseIsoDate(value: unknown): Date | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed;
}

function toIso(value: Date): string {
  return value.toISOString();
}

function addBusinessMinutes(start: Date, minutes: number): Date {
  const result = new Date(start.getTime());
  let remaining = Math.max(0, Math.round(minutes));
  while (remaining > 0) {
    result.setUTCMinutes(result.getUTCMinutes() + 1);
    const day = result.getUTCDay();
    if (day === 0 || day === 6) continue;
    remaining -= 1;
  }
  return result;
}

function addMinutesWithRule(start: Date, minutes: number, businessDays: boolean): Date {
  return businessDays ? addBusinessMinutes(start, minutes) : new Date(start.getTime() + minutes * 60_000);
}

function getTicketSettingsDefaults() {
  return structuredClone(DEFAULT_TICKET_SETTINGS);
}

function normalizeTicketSettingsRecord(raw: any) {
  const source = unwrapStoredValue(raw) ?? raw;
  const parsed = TicketSettingsSchema.safeParse(source);
  if (!parsed.success) return getTicketSettingsDefaults();
  return parsed.data;
}

async function readTicketSettings() {
  const stored = await kv.get("settings:tickets");
  if (!stored) return getTicketSettingsDefaults();
  return normalizeTicketSettingsRecord(stored);
}

function normalizeTicketAttachment(raw: any, actorId: string) {
  const parsed = TicketAttachmentSchema.safeParse(raw);
  if (!parsed.success) return null;
  return {
    id: parsed.data.id || crypto.randomUUID(),
    name: sanitizeText(parsed.data.name, 255),
    url: parsed.data.url,
    mimeType: sanitizeText(parsed.data.mimeType || "", 120),
    size: typeof parsed.data.size === "number" ? parsed.data.size : undefined,
    uploadedBy: parsed.data.uploadedBy || actorId,
    uploadedAt: parsed.data.uploadedAt || new Date().toISOString(),
  };
}

function createSlaObject(priority: "Low" | "Medium" | "High" | "Critical", createdAtIso: string, settings: any) {
  const createdAt = parseIsoDate(createdAtIso) || new Date();
  const rule = settings.slaRules?.[priority] || DEFAULT_TICKET_SETTINGS.slaRules[priority];
  const firstDue = addMinutesWithRule(createdAt, rule.firstResponseMinutes, Boolean(rule.businessDays));
  const resolutionDue = addMinutesWithRule(createdAt, rule.resolutionMinutes, Boolean(rule.businessDays));
  return {
    firstResponseDueAt: toIso(firstDue),
    resolutionDueAt: toIso(resolutionDue),
    firstResponseAt: "",
    resolutionAt: "",
    pausedAt: "",
    firstResponseStatus: "On Track" as const,
    resolutionStatus: "On Track" as const,
  };
}

function computeSlaStatusForDeadline(dueAt: string, completedAt: string, pausedAt: string, now = new Date()): "On Track" | "At Risk" | "Breached" | "Paused" | "Completed" {
  if (completedAt) return "Completed";
  if (pausedAt) return "Paused";

  const dueDate = parseIsoDate(dueAt);
  if (!dueDate) return "On Track";
  const diffMs = dueDate.getTime() - now.getTime();
  if (diffMs <= 0) return "Breached";
  if (diffMs <= 60 * 60 * 1000) return "At Risk";
  return "On Track";
}

function normalizeTicketRecord(raw: any) {
  const source = unwrapStoredValue(raw) ?? raw;
  if (!source || typeof source !== "object" || typeof source.id !== "string") return null;
  const createdAt = typeof source.createdAt === "string" ? source.createdAt : new Date().toISOString();
  const updatedAt = typeof source.updatedAt === "string" ? source.updatedAt : createdAt;
  const priority = source.priority === "Low" || source.priority === "Medium" || source.priority === "High" || source.priority === "Critical"
    ? source.priority
    : "Medium";
  const status = TicketStatusSchema.safeParse(source.status).success ? source.status : "Open";
  const impact = source.impact === "Low" || source.impact === "Medium" || source.impact === "High" ? source.impact : "Medium";
  const urgency = source.urgency === "Low" || source.urgency === "Medium" || source.urgency === "High" ? source.urgency : "Medium";
  const sourceChannel = TicketSourceSchema.safeParse(source.source).success ? source.source : "Portal";
  const dueDate = typeof source.dueDate === "string" ? source.dueDate : "";

  const attachments = Array.isArray(source.attachments)
    ? source.attachments
        .map((entry: any) => normalizeTicketAttachment(entry, source.requesterId || ""))
        .filter((entry: any) => Boolean(entry))
    : [];

  const sla = source.sla && typeof source.sla === "object"
    ? {
        firstResponseDueAt: typeof source.sla.firstResponseDueAt === "string" ? source.sla.firstResponseDueAt : createdAt,
        resolutionDueAt: typeof source.sla.resolutionDueAt === "string" ? source.sla.resolutionDueAt : createdAt,
        firstResponseAt: typeof source.sla.firstResponseAt === "string" ? source.sla.firstResponseAt : "",
        resolutionAt: typeof source.sla.resolutionAt === "string" ? source.sla.resolutionAt : "",
        pausedAt: typeof source.sla.pausedAt === "string" ? source.sla.pausedAt : "",
        firstResponseStatus: "On Track" as const,
        resolutionStatus: "On Track" as const,
      }
    : createSlaObject(priority, createdAt, getTicketSettingsDefaults());

  sla.firstResponseStatus = computeSlaStatusForDeadline(sla.firstResponseDueAt, sla.firstResponseAt, sla.pausedAt);
  sla.resolutionStatus = computeSlaStatusForDeadline(sla.resolutionDueAt, sla.resolutionAt, sla.pausedAt);

  return {
    id: source.id,
    ticketNumber: typeof source.ticketNumber === "string" ? source.ticketNumber : "",
    title: sanitizeText(source.title, 200),
    description: sanitizeText(source.description, 10000),
    address: sanitizeText(source.address, 300),
    soNumber: sanitizeText(source.soNumber, 80),
    category: sanitizeText(source.category, 100),
    subcategory: sanitizeText(source.subcategory, 120),
    priority,
    impact,
    urgency,
    status,
    requesterId: typeof source.requesterId === "string" ? source.requesterId : "",
    assignedAgentId: typeof source.assignedAgentId === "string" ? source.assignedAgentId : "",
    assignedGroup: normalizeTeamName(source.assignedGroup),
    source: sourceChannel,
    attachments,
    dueDate,
    firstResponseDueAt: sla.firstResponseDueAt,
    resolutionDueAt: sla.resolutionDueAt,
    createdAt,
    updatedAt,
    resolvedAt: typeof source.resolvedAt === "string" ? source.resolvedAt : "",
    closedAt: typeof source.closedAt === "string" ? source.closedAt : "",
    sla,
  };
}

function normalizeTicketCommentRecord(raw: any) {
  const source = unwrapStoredValue(raw) ?? raw;
  if (!source || typeof source !== "object" || typeof source.id !== "string") return null;
  const visibility = source.visibility === "internal" ? "internal" : "public";
  const attachments = Array.isArray(source.attachments)
    ? source.attachments
        .map((entry: any) => normalizeTicketAttachment(entry, source.authorId || ""))
        .filter((entry: any) => Boolean(entry))
    : [];
  return {
    id: source.id,
    ticketId: typeof source.ticketId === "string" ? source.ticketId : "",
    authorId: typeof source.authorId === "string" ? source.authorId : "",
    visibility,
    message: sanitizeText(source.message, 5000),
    attachments,
    createdAt: typeof source.createdAt === "string" ? source.createdAt : new Date().toISOString(),
  };
}

function normalizeTicketAuditRecord(raw: any) {
  const source = unwrapStoredValue(raw) ?? raw;
  if (!source || typeof source !== "object" || typeof source.id !== "string") return null;
  return {
    id: source.id,
    ticketId: typeof source.ticketId === "string" ? source.ticketId : "",
    actorId: typeof source.actorId === "string" ? source.actorId : "",
    action: sanitizeText(source.action, 200),
    oldValue: source.oldValue ?? null,
    newValue: source.newValue ?? null,
    createdAt: typeof source.createdAt === "string" ? source.createdAt : new Date().toISOString(),
  };
}

async function readTickets() {
  const rows = await kv.getByPrefix("ticket:");
  const tickets = rows
    .map((row) => normalizeTicketRecord(unwrapStoredValue(row)))
    .filter((entry): entry is any => Boolean(entry));
  return dedupeById(tickets);
}

async function readTicketComments(ticketId: string) {
  const rows = await kv.getByPrefix(`ticket-comment:${ticketId}:`);
  return rows
    .map((row) => normalizeTicketCommentRecord(unwrapStoredValue(row)))
    .filter((entry): entry is any => Boolean(entry))
    .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
}

async function readTicketAudits(ticketId: string) {
  const rows = await kv.getByPrefix(`ticket-audit:${ticketId}:`);
  return rows
    .map((row) => normalizeTicketAuditRecord(unwrapStoredValue(row)))
    .filter((entry): entry is any => Boolean(entry))
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
}

async function createTicketAudit(ticketId: string, actorId: string, action: string, oldValue: any, newValue: any) {
  const createdAt = new Date().toISOString();
  const id = crypto.randomUUID();
  await kv.set(`ticket-audit:${ticketId}:${createdAt}:${id}`, {
    id,
    ticketId,
    actorId,
    action,
    oldValue,
    newValue,
    createdAt,
  });
}

async function createTicketNotification(userId: string, payload: { ticketId: string; event: string; message: string; actorId: string }) {
  if (!userId) return;
  const id = crypto.randomUUID();
  const createdAt = new Date().toISOString();
  await kv.set(`ticket-notification:${userId}:${createdAt}:${id}`, {
    id,
    userId,
    ticketId: payload.ticketId,
    event: payload.event,
    message: sanitizeText(payload.message, 300),
    actorId: payload.actorId,
    createdAt,
    readAt: "",
  });
}

async function readTicketNotifications(userId: string) {
  const rows = await kv.getByPrefix(`ticket-notification:${userId}:`);
  return rows
    .map((row) => unwrapStoredValue(row))
    .filter((entry: any) => entry && typeof entry === "object" && typeof entry.id === "string")
    .sort((a: any, b: any) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());
}

function canViewTicket(ticket: any, user: any, role: AppRole): boolean {
  if (role === "admin") return true;
  const userId = user?.id || "";
  if (ticket.requesterId === userId) return true;
  if (ticket.assignedAgentId === userId) return true;
  const userTeams = getUserTeams(user).map((team) => normalizeTeamName(team).toLowerCase());
  const assignedGroup = normalizeTeamName(ticket.assignedGroup).toLowerCase();
  if (role === "team_lead" && assignedGroup && userTeams.includes(assignedGroup)) return true;
  return false;
}

function canManageTicket(ticket: any, user: any, role: AppRole): boolean {
  if (role === "admin") return true;
  const userId = user?.id || "";
  if (ticket.assignedAgentId === userId) return true;
  if (role === "team_lead") {
    const userTeams = getUserTeams(user).map((team) => normalizeTeamName(team).toLowerCase());
    const assignedGroup = normalizeTeamName(ticket.assignedGroup).toLowerCase();
    return !!assignedGroup && userTeams.includes(assignedGroup);
  }
  return false;
}

function canCloseTicket(ticket: any, user: any, role: AppRole): boolean {
  if (role === "admin") return true;
  const userId = user?.id || "";
  return ticket.requesterId === userId || ticket.assignedAgentId === userId || role === "team_lead";
}

function isTicketAgentUser(user: any, role: AppRole, ticket: any): boolean {
  if (role === "admin" || role === "team_lead") return true;
  const userId = user?.id || "";
  return ticket.assignedAgentId === userId;
}

function ensureTicketTransition(fromStatus: string, toStatus: string, actorCanOverride = false) {
  if (fromStatus === toStatus) return true;
  if (actorCanOverride) return true;
  const allowed = TICKET_STATUS_TRANSITIONS[fromStatus] || [];
  return allowed.includes(toStatus);
}

function applySlaPauseResume(current: any, nextStatus: string) {
  const now = new Date();
  const currentStatus = current.status;
  const currentPaused = typeof current.sla?.pausedAt === "string" ? current.sla.pausedAt : "";
  const enteringPending = TICKET_PENDING_STATUSES.has(nextStatus) && !TICKET_PENDING_STATUSES.has(currentStatus);
  const leavingPending = TICKET_ACTIVE_STATUSES.has(nextStatus) && TICKET_PENDING_STATUSES.has(currentStatus);

  if (enteringPending && !currentPaused) {
    current.sla.pausedAt = now.toISOString();
    return;
  }

  if (leavingPending && currentPaused) {
    const pausedAt = parseIsoDate(currentPaused);
    if (pausedAt) {
      const diffMs = Math.max(0, now.getTime() - pausedAt.getTime());
      if (!current.sla.firstResponseAt) {
        const firstDue = parseIsoDate(current.sla.firstResponseDueAt);
        if (firstDue) current.sla.firstResponseDueAt = new Date(firstDue.getTime() + diffMs).toISOString();
      }
      if (!current.sla.resolutionAt) {
        const resolutionDue = parseIsoDate(current.sla.resolutionDueAt);
        if (resolutionDue) current.sla.resolutionDueAt = new Date(resolutionDue.getTime() + diffMs).toISOString();
      }
    }
    current.sla.pausedAt = "";
  }

  if ((nextStatus === "Resolved" || nextStatus === "Closed" || nextStatus === "Cancelled") && currentPaused) {
    current.sla.pausedAt = "";
  }
}

function computeTicketSlaFlags(ticket: any) {
  ticket.sla.firstResponseStatus = computeSlaStatusForDeadline(
    ticket.sla.firstResponseDueAt,
    ticket.sla.firstResponseAt,
    ticket.sla.pausedAt,
  );
  ticket.sla.resolutionStatus = computeSlaStatusForDeadline(
    ticket.sla.resolutionDueAt,
    ticket.sla.resolutionAt,
    ticket.sla.pausedAt,
  );
}

function serializeTicket(ticket: any, directory: Record<string, string>) {
  const normalized = normalizeTicketRecord(ticket);
  if (!normalized) return null;
  return {
    ...normalized,
    requesterName: resolveUserName(normalized.requesterId, directory, normalized.requesterId),
    assignedAgentName: resolveUserName(normalized.assignedAgentId, directory, normalized.assignedAgentId),
  };
}

async function buildTicketDashboardStats(user: any, role: AppRole) {
  const tickets = (await readTickets())
    .filter((ticket) => canViewTicket(ticket, user, role))
    .map((ticket) => {
      computeTicketSlaFlags(ticket);
      return ticket;
    });

  const now = new Date();
  const startToday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const resolvedToday = tickets.filter((ticket) => {
    const resolvedAt = parseIsoDate(ticket.resolvedAt || "");
    return resolvedAt ? resolvedAt.getTime() >= startToday.getTime() : false;
  });

  const firstResponseDurations = tickets
    .filter((ticket) => ticket.sla?.firstResponseAt)
    .map((ticket) => {
      const start = parseIsoDate(ticket.createdAt);
      const end = parseIsoDate(ticket.sla.firstResponseAt);
      if (!start || !end) return null;
      return Math.max(0, Math.round((end.getTime() - start.getTime()) / 60_000));
    })
    .filter((value): value is number => typeof value === "number");

  const resolutionDurations = tickets
    .filter((ticket) => ticket.sla?.resolutionAt)
    .map((ticket) => {
      const start = parseIsoDate(ticket.createdAt);
      const end = parseIsoDate(ticket.sla.resolutionAt);
      if (!start || !end) return null;
      return Math.max(0, Math.round((end.getTime() - start.getTime()) / 60_000));
    })
    .filter((value): value is number => typeof value === "number");

  const byStatus = tickets.reduce((acc, ticket) => {
    acc[ticket.status] = (acc[ticket.status] || 0) + 1;
    return acc;
  }, {} as Record<string, number>);
  const byPriority = tickets.reduce((acc, ticket) => {
    acc[ticket.priority] = (acc[ticket.priority] || 0) + 1;
    return acc;
  }, {} as Record<string, number>);

  return {
    totalOpenTickets: tickets.filter((ticket) => !["Closed", "Cancelled"].includes(ticket.status)).length,
    ticketsAssignedToMe: tickets.filter((ticket) => ticket.assignedAgentId === user.id).length,
    criticalTickets: tickets.filter((ticket) => ticket.priority === "Critical" && ticket.status !== "Closed").length,
    slaBreachedTickets: tickets.filter((ticket) => ticket.sla.firstResponseStatus === "Breached" || ticket.sla.resolutionStatus === "Breached").length,
    slaAtRiskTickets: tickets.filter((ticket) => ticket.sla.firstResponseStatus === "At Risk" || ticket.sla.resolutionStatus === "At Risk").length,
    ticketsResolvedToday: resolvedToday.length,
    averageFirstResponseMinutes: firstResponseDurations.length > 0
      ? Number((firstResponseDurations.reduce((sum, value) => sum + value, 0) / firstResponseDurations.length).toFixed(2))
      : 0,
    averageResolutionMinutes: resolutionDurations.length > 0
      ? Number((resolutionDurations.reduce((sum, value) => sum + value, 0) / resolutionDurations.length).toFixed(2))
      : 0,
    byStatus,
    byPriority,
  };
}

function dedupeById<T extends { id: string; createdAt?: string; updatedAt?: string }>(records: T[]): T[] {
  const map = new Map<string, T>();
  for (const record of records) {
    const existing = map.get(record.id);
    if (!existing) {
      map.set(record.id, record);
      continue;
    }

    const recordTs = new Date(record.updatedAt || record.createdAt || 0).getTime();
    const existingTs = new Date(existing.updatedAt || existing.createdAt || 0).getTime();
    if (recordTs >= existingTs) {
      map.set(record.id, record);
    }
  }

  return Array.from(map.values());
}

async function readProjects() {
  const rows = await kv.getByPrefixAndLength("project:", 44, 10000);
  const projects = rows
    .map((row) => normalizeProjectRecord(unwrapStoredValue(row)))
    .filter((project): project is any => project !== null);

  return dedupeById(projects);
}

async function readTasks() {
  const rows = await kv.getByPrefixAndLength("task:", 41, 10000);
  const tasks = rows
    .map((row) => normalizeTaskRecord(unwrapStoredValue(row)))
    .filter((task): task is any => task !== null);

  return dedupeById(tasks);
}

async function readAvSchedules() {
  const rows = await kv.getByPrefixAndLength("av-schedule:", 48, 10000);
  const entries = rows
    .map((row) => normalizeAvScheduleRecord(unwrapStoredValue(row)))
    .filter((entry): entry is any => entry !== null);

  return dedupeById(entries);
}

async function readTeams() {
  const rows = await kv.getByPrefixAndLength("team:", 41, 10000);
  const teams = rows
    .map((row) => normalizeTeamRecord(unwrapStoredValue(row)))
    .filter((team): team is any => team !== null);

  return dedupeById(teams);
}

async function readAppSettings() {
  const stored = await kv.get("settings:global");
  return normalizeAppSettingsRecord(stored);
}

async function readUserSettings(userId: string) {
  const stored = await kv.get(`settings:user:${userId}`);
  return normalizeUserSettingsRecord(stored);
}

async function readUserQuotaTarget(userId: string): Promise<number> {
  const target = await readUserQuotaTargetRecord(userId);
  return target.amount;
}

async function readUserQuotaTargetRecord(userId: string): Promise<{ amount: number; updatedAt: string }> {
  const key = `quota-target:${userId}`;
  const stored = await kv.get(key);
  const normalized = normalizeQuotaTargetRecord(stored);
  return {
    amount: normalized?.amount || 0,
    updatedAt: normalized?.updatedAt || "",
  };
}

async function listQuotaTargets() {
  const rows = await kv.getByPrefix("quota-target:");
  const targets = rows
    .map((row) => normalizeQuotaTargetRecord(unwrapStoredValue(row)))
    .filter((entry): entry is { userId: string; amount: number; updatedAt: string } => Boolean(entry))
    .sort((a, b) => b.amount - a.amount);
  return targets;
}

async function findProjectStorageKeys(projectId: string): Promise<string[]> {
  const rows = await kv.getByPrefix("project:");
  return rows
    .map((row) => {
      const project = normalizeProjectRecord(unwrapStoredValue(row));
      return {
        key: row?.key,
        match: project?.id === projectId,
        ts: new Date(project?.updatedAt || project?.createdAt || 0).getTime(),
      };
    })
    .filter((entry) => entry.match && typeof entry.key === "string" && entry.key.length > 0)
    .sort((a, b) => b.ts - a.ts)
    .map((entry) => entry.key as string);
}

async function findTaskStorageKeys(taskId: string): Promise<string[]> {
  const rows = await kv.getByPrefix("task:");
  return rows
    .map((row) => {
      const task = normalizeTaskRecord(unwrapStoredValue(row));
      return {
        key: row?.key,
        match: task?.id === taskId,
        ts: new Date(task?.updatedAt || task?.createdAt || 0).getTime(),
      };
    })
    .filter((entry) => entry.match && typeof entry.key === "string" && entry.key.length > 0)
    .sort((a, b) => b.ts - a.ts)
    .map((entry) => entry.key as string);
}

async function findAvScheduleStorageKeys(entryId: string): Promise<string[]> {
  const rows = await kv.getByPrefix("av-schedule:");
  return rows
    .map((row) => {
      const entry = normalizeAvScheduleRecord(unwrapStoredValue(row));
      return {
        key: row?.key,
        match: entry?.id === entryId,
        ts: new Date(entry?.updatedAt || entry?.createdAt || 0).getTime(),
      };
    })
    .filter((entry) => entry.match && typeof entry.key === "string" && entry.key.length > 0)
    .sort((a, b) => b.ts - a.ts)
    .map((entry) => entry.key as string);
}

async function findTeamStorageKeys(teamId: string): Promise<string[]> {
  const rows = await kv.getByPrefix("team:");
  return rows
    .map((row) => {
      const team = normalizeTeamRecord(unwrapStoredValue(row));
      return {
        key: row?.key,
        match: team?.id === teamId,
        ts: new Date(team?.updatedAt || team?.createdAt || 0).getTime(),
      };
    })
    .filter((entry) => entry.match && typeof entry.key === "string" && entry.key.length > 0)
    .sort((a, b) => b.ts - a.ts)
    .map((entry) => entry.key as string);
}

function serializeProject(project: any, directory: Record<string, string>) {
  const techAssignedIds = normalizeStringArray(Array.isArray(project.techAssignedIds) ? project.techAssignedIds : []);
  const techAssignedNames = techAssignedIds
    .map((id: string) => resolveUserName(id, directory))
    .filter(Boolean);
  const visibleTeams = normalizeStringArray(Array.isArray(project.visibleTeams) ? project.visibleTeams : []);

  return {
    id: project.id,
    userId: typeof project.userId === "string" ? project.userId : "",
    projectName: project.projectName || "",
    client: project.client || "",
    projectType: normalizeProjectType(project.projectType || project.project_type),
    proposalStage: project.proposalStage || project.proposal_stage || "Draft",
    sourceProposalId: typeof project.sourceProposalId === "string"
      ? project.sourceProposalId
      : (typeof project.source_proposal_id === "string" ? project.source_proposal_id : ""),
    description: project.description || "",
    purchaseOrderNo: project.purchaseOrderNo || "",
    salesType: project.salesType || "",
    projectMonth: project.projectMonth || "",
    driveLink: sanitizeHttpUrl(
      typeof project.driveLink === "string"
        ? project.driveLink
        : (typeof project.drive_link === "string" ? project.drive_link : ""),
    ),
    accountManager: project.accountManager || "",
    techAssignedIds,
    techAssignedNames,
    visibleTeams,
    visibleTeamNames: visibleTeams,
    team: project.team || "",
    amount: typeof project.amount === "number" ? project.amount : 0,
    startDate: project.startDate || "",
    targetEndDate: project.targetEndDate || "",
    priority: project.priority,
    status: project.status,
    riskLevel: project.riskLevel || "Low",
    progress: typeof project.progress === "number" ? project.progress : 0,
    referenceLinks: Array.isArray(project.referenceLinks) ? project.referenceLinks : [],
    notes: (Array.isArray(project.notes) ? project.notes : []).map((entry: any) => ({
      id: typeof entry?.id === "string" ? entry.id : crypto.randomUUID(),
      body: typeof entry?.body === "string" ? entry.body : "",
      createdBy: typeof entry?.createdBy === "string" ? entry.createdBy : "",
      createdByName: typeof entry?.createdByName === "string" && entry.createdByName.trim()
        ? entry.createdByName
        : resolveUserName(entry?.createdBy || "", directory, "User"),
      createdAt: typeof entry?.createdAt === "string" ? entry.createdAt : new Date().toISOString(),
    })),
    createdBy: project.createdBy || "",
    createdAt: project.createdAt || new Date().toISOString(),
    updatedAt: project.updatedAt || project.createdAt || new Date().toISOString(),
    lastUpdated: project.updatedAt,
  };
}

function serializeTask(task: any, projectMap: Record<string, any>, directory: Record<string, string>) {
  const derived = computeTaskDerived(task);
  return {
    ...task,
    projectName: projectMap[task.projectId]?.projectName || "",
    assignedToName: resolveUserName(task.assignedTo || "", directory, task.assignedTo || ""),
    requestedByName: resolveUserName(task.requestedBy || "", directory, task.requestedBy || ""),
    daysRemaining: derived.daysRemaining,
    isOverdue: derived.isOverdue,
  };
}

function serializeAvSchedule(entry: any, directory: Record<string, string>) {
  return {
    id: entry.id,
    userId: entry.userId,
    userName: resolveUserName(entry.userId, directory, "User"),
    date: entry.date,
    whereabouts: entry.whereabouts,
    workMode: entry.workMode === "WFH" ? "WFH" : "In Office",
    note: entry.note || "",
    createdAt: entry.createdAt || new Date().toISOString(),
    updatedAt: entry.updatedAt || entry.createdAt || new Date().toISOString(),
  };
}

function serializeRole(value: unknown): AppRole {
  if (value === "admin" || value === "team_lead" || value === "user") return value;
  return "user";
}

async function replaceTeamInUsers(oldTeamName: string, nextTeamName: string | null) {
  const sourceTeam = normalizeTeamName(oldTeamName);
  if (!sourceTeam) return;
  const targetTeam = nextTeamName ? normalizeTeamName(nextTeamName) : "";
  const users = await listAuthUsers(true);

  for (const authUser of users) {
    const currentTeams = getUserTeams(authUser);
    if (!currentTeams.includes(sourceTeam)) continue;

    const replaced = normalizeStringArray([
      ...currentTeams.filter((team) => team !== sourceTeam),
      targetTeam,
    ]);

    const metadata = withDefaultTeamMetadata(
      {
        ...(authUser.user_metadata || {}),
        teams: replaced,
        team: replaced[0] || "",
      },
      normalizeRole(authUser.user_metadata?.role),
    );
    await supabase.auth.admin.updateUserById(authUser.id, {
      user_metadata: metadata,
    });
  }
}

async function setTeamMembers(teamName: string, memberIds: string[]) {
  const normalizedTeamName = normalizeTeamName(teamName);
  if (!normalizedTeamName) return;

  const users = await listAuthUsers(true);
  const activeUsers = users.filter((authUser) => authUser.user_metadata?.isActive !== false);
  const validUserIds = new Set(activeUsers.map((authUser) => authUser.id));
  const memberIdSet = new Set(memberIds.filter((id) => validUserIds.has(id)));

  for (const authUser of users) {
    const currentTeams = getUserTeams(authUser);
    const shouldBeMember = memberIdSet.has(authUser.id);
    const isMember = currentTeams.includes(normalizedTeamName);
    if (shouldBeMember === isMember) continue;

    const nextTeams = shouldBeMember
      ? normalizeStringArray([...currentTeams, normalizedTeamName])
      : currentTeams.filter((team) => team !== normalizedTeamName);

    const metadata = withDefaultTeamMetadata(
      {
        ...(authUser.user_metadata || {}),
        teams: nextTeams,
        team: nextTeams[0] || "",
      },
      normalizeRole(authUser.user_metadata?.role),
    );
    await supabase.auth.admin.updateUserById(authUser.id, {
      user_metadata: metadata,
    });
  }
}

async function replaceTeamInProjects(oldTeamName: string, nextTeamName: string | null) {
  const sourceTeam = normalizeTeamName(oldTeamName);
  if (!sourceTeam) return;
  const targetTeam = nextTeamName ? normalizeTeamName(nextTeamName) : "";

  const projects = await readProjects();
  for (const project of projects) {
    const currentTeam = normalizeTeamName(project.team);
    const currentVisibleTeams = normalizeStringArray(Array.isArray(project.visibleTeams) ? project.visibleTeams : []);
    const includesVisible = currentVisibleTeams.includes(sourceTeam);
    const matchesTeam = currentTeam === sourceTeam;
    if (!matchesTeam && !includesVisible) continue;

    const nextTeam = matchesTeam ? targetTeam : currentTeam;
    const nextVisibleTeams = normalizeStringArray([
      ...currentVisibleTeams.filter((team) => team !== sourceTeam),
      targetTeam,
      nextTeam,
    ]);
    const normalized = normalizeProjectForStorage(
      {
        ...project,
        team: nextTeam,
        visibleTeams: nextVisibleTeams,
      },
      project.createdBy || "",
    );
    const updated = {
      ...project,
      ...normalized,
      id: project.id,
      createdBy: project.createdBy || "",
      createdAt: project.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    await kv.set(`project:${project.id}`, updated);
  }
}

async function serializeTeams() {
  const [storedTeams, authUsers, projects] = await Promise.all([
    readTeams(),
    listAuthUsers(false),
    readProjects(),
  ]);

  const teamByName = new Map<string, any>();
  for (const teamName of DEFAULT_TEAMS) {
    const normalizedName = normalizeTeamName(teamName);
    teamByName.set(normalizedName.toLowerCase(), {
      id: `virtual:${normalizedName.toLowerCase().replace(/\s+/g, "-")}`,
      name: normalizedName,
      description: "",
      createdBy: "",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
  }
  for (const team of storedTeams) {
    teamByName.set(team.name.toLowerCase(), team);
  }
  for (const authUser of authUsers) {
    for (const teamName of getUserTeams(authUser)) {
      const normalizedName = normalizeTeamName(teamName);
      const key = normalizedName.toLowerCase();
      if (!teamByName.has(key)) {
        teamByName.set(key, {
          id: `virtual:${key.replace(/\s+/g, "-")}`,
          name: normalizedName,
          description: "",
          createdBy: "",
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        });
      }
    }
  }
  for (const project of projects) {
    const names = normalizeStringArray([
      project.team,
      ...(Array.isArray(project.visibleTeams) ? project.visibleTeams : []),
    ]);
    for (const teamName of names) {
      const normalizedName = normalizeTeamName(teamName);
      const key = normalizedName.toLowerCase();
      if (!teamByName.has(key)) {
        teamByName.set(key, {
          id: `virtual:${key.replace(/\s+/g, "-")}`,
          name: normalizedName,
          description: "",
          createdBy: "",
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        });
      }
    }
  }

  const membersByTeam = new Map<string, Array<{ id: string; name: string; email: string; role: AppRole }>>();
  for (const authUser of authUsers) {
    const member = {
      id: authUser.id,
      name: authUser.user_metadata?.name || authUser.email || "User",
      email: authUser.email || "",
      role: serializeRole(authUser.user_metadata?.role),
    };
    for (const teamName of getUserTeams(authUser)) {
      const key = normalizeTeamName(teamName).toLowerCase();
      const list = membersByTeam.get(key) || [];
      list.push(member);
      membersByTeam.set(key, list);
    }
  }

  return Array.from(teamByName.values())
    .map((team) => {
      const key = normalizeTeamName(team.name).toLowerCase();
      const members = membersByTeam.get(key) || [];
      return {
        id: team.id,
        name: team.name,
        description: team.description || "",
        memberCount: members.length,
        members,
        createdBy: team.createdBy || "",
        createdAt: team.createdAt || new Date().toISOString(),
        updatedAt: team.updatedAt || team.createdAt || new Date().toISOString(),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

async function ensureStoredTeams(teamNames: string[], actorId: string) {
  const existing = await readTeams();
  const existingNames = new Set(existing.map((team) => team.name.toLowerCase()));
  for (const teamName of teamNames) {
    const normalizedName = normalizeTeamName(teamName);
    if (!normalizedName) continue;
    if (existingNames.has(normalizedName.toLowerCase())) continue;
    const teamId = crypto.randomUUID();
    const payload = normalizeTeamForStorage({ name: normalizedName, description: "" }, actorId);
    await kv.set(`team:${teamId}`, {
      ...payload,
      id: teamId,
      createdBy: actorId,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    existingNames.add(normalizedName.toLowerCase());
  }
}

async function collectKnownTeamNames() {
  const [projects, users] = await Promise.all([
    readProjects(),
    listAuthUsers(false),
  ]);

  return normalizeStringArray([
    ...DEFAULT_TEAMS,
    ...projects.map((project) => project.team || ""),
    ...projects.flatMap((project) => (Array.isArray(project.visibleTeams) ? project.visibleTeams : [])),
    ...users.flatMap((authUser) => getUserTeams(authUser)),
  ]);
}

// Enable logger
app.use('*', logger(console.log));

// Enable CORS for all routes and methods
app.use(
  "/*",
  cors({
    origin: "*",
    allowHeaders: ["Content-Type", "Authorization"],
    allowMethods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    exposeHeaders: ["Content-Length"],
    maxAge: 600,
  }),
);

// Health check endpoint
app.get("/server/health", (c) => {
  return c.json({ status: "ok" });
});

// ==================== AUTH ROUTES ====================

// Sign up new user
app.post("/server/signup", async (c) => {
  try {
    const payload = await c.req.json();
    const parsed = z.object({
      email: z.string().email(),
      password: z.string().min(6),
      name: z.string().min(1),
    }).safeParse(payload);

    if (!parsed.success) {
      return c.json({ error: parsed.error.flatten() }, 400);
    }

    const { email, password, name } = parsed.data;
    const userMetadata = withDefaultTeamMetadata(
      { name, isActive: true },
      "user",
    );
    const { data, error } = await supabase.auth.admin.createUser({
      email,
      password,
      user_metadata: userMetadata,
      // Automatically confirm the user's email since an email server hasn't been configured.
      email_confirm: true
    });

    if (error) {
      console.error('Signup error:', error);
      return c.json({ error: error.message }, 400);
    }

    return c.json({ user: data.user });
  } catch (err) {
    console.error('Signup exception:', err);
    return c.json({ error: 'Signup failed' }, 500);
  }
});

// Check if demo account exists and create if needed
app.post("/server/setup-demo", async (c) => {
  try {
    const demoEmail = 'demo@taskflow.com';
    const demoPassword = 'demo123';
    const demoName = 'Demo User';

    const usersResult = await supabase.auth.admin.listUsers({
      page: 1,
      perPage: 1000,
    });
    if (usersResult.error) {
      return c.json({ error: usersResult.error.message }, 500);
    }

    const existing = usersResult.data.users.find(
      (user) => (user.email || '').toLowerCase() === demoEmail,
    );

    if (existing?.id) {
      const refreshedMetadata = withDefaultTeamMetadata(
        {
          ...(existing.user_metadata || {}),
          name: demoName,
          isActive: true,
        },
        "user",
      );
      await supabase.auth.admin.updateUserById(existing.id, {
        password: demoPassword,
        user_metadata: refreshedMetadata,
      });
      return c.json({ message: 'Demo account already exists', exists: true });
    }

    const demoMetadata = withDefaultTeamMetadata(
      { name: demoName, isActive: true },
      "user",
    );
    const { data, error } = await supabase.auth.admin.createUser({
      email: demoEmail,
      password: demoPassword,
      user_metadata: demoMetadata,
      email_confirm: true
    });

    if (error || !data.user) {
      return c.json({ error: error?.message || "Failed to create demo account" }, 400);
    }

    return c.json({ message: 'Demo account created', exists: false });
  } catch (err) {
    console.error('Setup demo error:', err);
    return c.json({ error: 'Failed to setup demo account' }, 500);
  }
});

app.get("/server/me", async (c) => {
  try {
    const user = await getAuthUser(c);
    if (!user?.id) return c.json({ error: "Unauthorized" }, 401);
    const teams = getUserTeams(user);

    return c.json({
      user: {
        id: user.id,
        email: user.email || "",
        name: user.user_metadata?.name || "User",
        role: getRoleFromUser(user),
        isActive: isUserActive(user),
        team: teams[0] || "",
        teams,
      },
    });
  } catch (error) {
    console.error("Get me error:", error);
    return c.json({ error: "Failed to fetch profile" }, 500);
  }
});

app.put("/server/me", async (c) => {
  try {
    const user = await getAuthUser(c);
    if (!user?.id) return c.json({ error: "Unauthorized" }, 401);

    const parsed = UserProfileUpdateSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json({ error: parsed.error.flatten() }, 400);
    }

    const current = await supabase.auth.admin.getUserById(user.id);
    if (current.error || !current.data.user?.id) {
      return c.json({ error: "User not found" }, 404);
    }

    const existingMetadata = current.data.user.user_metadata || {};
    const nextMetadata = {
      ...existingMetadata,
      ...(parsed.data.name ? { name: parsed.data.name } : {}),
    };

    const updatePayload: { user_metadata: Record<string, unknown>; password?: string } = {
      user_metadata: nextMetadata,
    };
    if (parsed.data.password) {
      updatePayload.password = parsed.data.password;
    }

    const updated = await supabase.auth.admin.updateUserById(user.id, updatePayload);
    if (updated.error) {
      return c.json({ error: updated.error.message }, 400);
    }

    const refreshed = updated.data.user || current.data.user;
    const teams = getUserTeams(refreshed);
    return c.json({
      user: {
        id: refreshed.id,
        email: refreshed.email || "",
        name: refreshed.user_metadata?.name || "User",
        role: getRoleFromUser(refreshed),
        isActive: isUserActive(refreshed),
        team: teams[0] || "",
        teams,
      },
    });
  } catch (error) {
    console.error("Update me error:", error);
    return c.json({ error: "Failed to update profile" }, 500);
  }
});

app.get("/server/users", async (c) => {
  try {
    const user = await getAuthUser(c);
    if (!user?.id) return c.json({ error: "Unauthorized" }, 401);

    const role = getRoleFromUser(user);
    if (!canManageTeams(role) && !canManageUsers(role)) {
      return c.json({
        users: [{
          id: user.id,
          email: user.email || "",
          name: user.user_metadata?.name || "User",
          role,
          isActive: isUserActive(user),
          teams: getUserTeams(user),
        }],
      });
    }

    const usersResult = await supabase.auth.admin.listUsers({
      page: 1,
      perPage: 1000,
    });
    if (usersResult.error) {
      return c.json({ error: usersResult.error.message }, 500);
    }

    return c.json({
      users: usersResult.data.users
        .filter((authUser) => authUser.user_metadata?.isActive !== false)
        .map((authUser) => ({
          id: authUser.id,
          email: authUser.email || "",
          name: authUser.user_metadata?.name || authUser.email || "User",
          role: authUser.user_metadata?.role === "admin"
            ? "admin"
            : authUser.user_metadata?.role === "team_lead"
            ? "team_lead"
            : "user",
          isActive: authUser.user_metadata?.isActive !== false,
          teams: getUserTeams(authUser),
        })),
    });
  } catch (error) {
    console.error("Get users error:", error);
    return c.json({ error: "Failed to fetch users" }, 500);
  }
});

app.get("/server/admin/users", async (c) => {
  try {
    const user = await getAuthUser(c);
    if (!user?.id) return c.json({ error: "Unauthorized" }, 401);
    if (!canManageUsers(getRoleFromUser(user))) return c.json({ error: "Forbidden" }, 403);

    const usersResult = await supabase.auth.admin.listUsers({
      page: 1,
      perPage: 1000,
    });
    if (usersResult.error) {
      return c.json({ error: usersResult.error.message }, 500);
    }

    return c.json({
      users: usersResult.data.users.map((authUser) => ({
        id: authUser.id,
        email: authUser.email || "",
        fullName: authUser.user_metadata?.name || authUser.email || "User",
        role: authUser.user_metadata?.role === "admin"
          ? "admin"
          : authUser.user_metadata?.role === "team_lead"
          ? "team_lead"
          : "user",
        isActive: authUser.user_metadata?.isActive !== false,
        teams: getUserTeams(authUser),
        createdAt: authUser.created_at,
        updatedAt: authUser.updated_at,
      })),
    });
  } catch (error) {
    console.error("Admin list users error:", error);
    return c.json({ error: "Failed to fetch users" }, 500);
  }
});

app.post("/server/admin/users", async (c) => {
  try {
    const user = await getAuthUser(c);
    if (!user?.id) return c.json({ error: "Unauthorized" }, 401);
    if (!canManageUsers(getRoleFromUser(user))) return c.json({ error: "Forbidden" }, 403);

    const parsed = AdminCreateUserSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json({ error: parsed.error.flatten() }, 400);
    }

    const payload = parsed.data;
    const createdMetadata = withDefaultTeamMetadata(
      { name: payload.fullName, isActive: payload.isActive },
      payload.role,
    );
    const created = await supabase.auth.admin.createUser({
      email: payload.email,
      password: payload.password,
      email_confirm: true,
      user_metadata: createdMetadata,
    });

    if (created.error || !created.data.user?.id) {
      return c.json({ error: created.error?.message || "Failed to create user" }, 400);
    }

    invalidateUserDirectoryCache();
    return c.json({
      user: {
        id: created.data.user.id,
        email: payload.email,
        fullName: payload.fullName,
        role: payload.role,
        isActive: payload.isActive,
      },
    });
  } catch (error) {
    console.error("Admin create user error:", error);
    return c.json({ error: "Failed to create user" }, 500);
  }
});

app.put("/server/admin/users/:id", async (c) => {
  try {
    const user = await getAuthUser(c);
    if (!user?.id) return c.json({ error: "Unauthorized" }, 401);
    if (!canManageUsers(getRoleFromUser(user))) return c.json({ error: "Forbidden" }, 403);

    const parsed = AdminUpdateUserSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json({ error: parsed.error.flatten() }, 400);
    }

    const userId = c.req.param("id");
    const current = await supabase.auth.admin.getUserById(userId);
    if (current.error || !current.data.user?.id) {
      return c.json({ error: "User not found" }, 404);
    }

    const existingMetadata = current.data.user.user_metadata || {};
    const nextRole = parsed.data.role ? normalizeRole(parsed.data.role) : normalizeRole(existingMetadata.role);
    const mergedMetadata = {
      ...existingMetadata,
      ...(parsed.data.fullName ? { name: parsed.data.fullName } : {}),
      ...(typeof parsed.data.isActive === "boolean" ? { isActive: parsed.data.isActive } : {}),
    };
    const nextMetadata = withDefaultTeamMetadata(mergedMetadata, nextRole);

    const updated = await supabase.auth.admin.updateUserById(userId, {
      user_metadata: nextMetadata,
    });

    if (updated.error) {
      return c.json({ error: updated.error.message }, 400);
    }

    invalidateUserDirectoryCache();
    return c.json({
      user: {
        id: userId,
        email: updated.data.user?.email || current.data.user.email || "",
        fullName: nextMetadata.name || "User",
        role: nextMetadata.role === "admin"
          ? "admin"
          : nextMetadata.role === "team_lead"
          ? "team_lead"
          : "user",
        isActive: nextMetadata.isActive !== false,
      },
    });
  } catch (error) {
    console.error("Admin update user error:", error);
    return c.json({ error: "Failed to update user" }, 500);
  }
});

app.delete("/server/admin/users/:id", async (c) => {
  try {
    const user = await getAuthUser(c);
    if (!user?.id) return c.json({ error: "Unauthorized" }, 401);
    if (!canManageUsers(getRoleFromUser(user))) return c.json({ error: "Forbidden" }, 403);

    const userId = c.req.param("id");
    if (userId === user.id) {
      return c.json({ error: "You cannot delete your own account while signed in" }, 400);
    }

    const current = await supabase.auth.admin.getUserById(userId);
    if (current.error || !current.data.user?.id) {
      return c.json({ error: "User not found" }, 404);
    }

    const deleted = await supabase.auth.admin.deleteUser(userId);
    if (deleted.error) {
      return c.json({ error: deleted.error.message }, 400);
    }

    invalidateUserDirectoryCache();
    return c.json({ success: true });
  } catch (error) {
    console.error("Admin delete user error:", error);
    return c.json({ error: "Failed to delete user" }, 500);
  }
});

// ==================== SETTINGS ROUTES ====================

app.get("/server/navigation-settings", async (c) => {
  try {
    const user = await getAuthUser(c);
    if (!user?.id) return c.json({ error: "Unauthorized" }, 401);

    const settings = await readAppSettings();
    return c.json({ tabAccess: settings.tabAccess || DEFAULT_APP_SETTINGS.tabAccess });
  } catch (error) {
    console.error("Get navigation settings error:", error);
    return c.json({ error: "Failed to fetch navigation settings" }, 500);
  }
});

app.get("/server/user-settings", async (c) => {
  try {
    const user = await getAuthUser(c);
    if (!user?.id) return c.json({ error: "Unauthorized" }, 401);

    const settings = await readUserSettings(user.id);
    return c.json({ settings });
  } catch (error) {
    console.error("Get user settings error:", error);
    return c.json({ error: "Failed to fetch user settings" }, 500);
  }
});

app.put("/server/user-settings", async (c) => {
  try {
    const user = await getAuthUser(c);
    if (!user?.id) return c.json({ error: "Unauthorized" }, 401);

    const parsed = UserSettingsPayloadSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json({ error: parsed.error.flatten() }, 400);
    }

    const existing = await readUserSettings(user.id);
    const nextSettings = normalizeUserSettingsRecord({
      ...existing,
      ...parsed.data,
      updatedAt: new Date().toISOString(),
    });

    await kv.set(`settings:user:${user.id}`, nextSettings);
    return c.json({ settings: nextSettings });
  } catch (error) {
    console.error("Update user settings error:", error);
    return c.json({ error: "Failed to update user settings" }, 500);
  }
});

app.get("/server/settings", async (c) => {
  try {
    const user = await getAuthUser(c);
    if (!user?.id) return c.json({ error: "Unauthorized" }, 401);
    const role = getRoleFromUser(user);
    if (!canManageSystemSettings(role)) return c.json({ error: "Forbidden" }, 403);

    const settings = await readAppSettings();
    return c.json({ settings });
  } catch (error) {
    console.error("Get settings error:", error);
    return c.json({ error: "Failed to fetch settings" }, 500);
  }
});

app.put("/server/settings", async (c) => {
  try {
    const user = await getAuthUser(c);
    if (!user?.id) return c.json({ error: "Unauthorized" }, 401);
    const role = getRoleFromUser(user);
    if (!canManageSystemSettings(role)) return c.json({ error: "Forbidden" }, 403);

    const parsed = AppSettingsPayloadSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json({ error: parsed.error.flatten() }, 400);
    }

    const existing = await readAppSettings();
    const nextSettings = normalizeAppSettingsRecord({
      ...existing,
      ...parsed.data,
      updatedAt: new Date().toISOString(),
      updatedBy: user.id,
    });

    await kv.set("settings:global", nextSettings);
    return c.json({ settings: nextSettings });
  } catch (error) {
    console.error("Update settings error:", error);
    return c.json({ error: "Failed to update settings" }, 500);
  }
});

// ==================== TEAM ROUTES ====================

app.get("/server/teams", async (c) => {
  try {
    const user = await getAuthUser(c);
    if (!user?.id) return c.json({ error: "Unauthorized" }, 401);

    await ensureStoredTeams(await collectKnownTeamNames(), user.id);
    const teams = await serializeTeams();
    return c.json({ teams });
  } catch (error) {
    console.error("Get teams error:", error);
    return c.json({ error: "Failed to fetch teams" }, 500);
  }
});

app.post("/server/teams", async (c) => {
  try {
    const user = await getAuthUser(c);
    if (!user?.id) return c.json({ error: "Unauthorized" }, 401);
    const role = getRoleFromUser(user);
    if (!canManageTeams(role)) return c.json({ error: "Forbidden" }, 403);

    await ensureStoredTeams(await collectKnownTeamNames(), user.id);
    const parsed = TeamPayloadSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json({ error: parsed.error.flatten() }, 400);
    }

    const nextName = normalizeTeamName(parsed.data.name);
    const existing = await serializeTeams();
    if (existing.some((team) => team.name.toLowerCase() === nextName.toLowerCase())) {
      return c.json({ error: "Team name already exists" }, 400);
    }

    const teamId = crypto.randomUUID();
    const normalized = normalizeTeamForStorage(parsed.data, user.id);
    const teamData = {
      ...normalized,
      id: teamId,
      createdBy: user.id,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    await kv.set(`team:${teamId}`, teamData);

    const teams = await serializeTeams();
    const team = teams.find((entry) => entry.id === teamId);
    return c.json({ team });
  } catch (error) {
    console.error("Create team error:", error);
    return c.json({ error: "Failed to create team" }, 500);
  }
});

app.put("/server/teams/:id", async (c) => {
  try {
    const user = await getAuthUser(c);
    if (!user?.id) return c.json({ error: "Unauthorized" }, 401);
    const role = getRoleFromUser(user);
    if (!canManageTeams(role)) return c.json({ error: "Forbidden" }, 403);

    await ensureStoredTeams(await collectKnownTeamNames(), user.id);
    const teamId = c.req.param("id");
    const parsed = TeamPayloadSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json({ error: parsed.error.flatten() }, 400);
    }

    const keys = await findTeamStorageKeys(teamId);
    if (keys.length === 0) {
      return c.json({ error: "Team not found" }, 404);
    }
    const existingRaw = await kv.get(keys[0]);
    const existing = normalizeTeamRecord(unwrapStoredValue(existingRaw));
    if (!existing) {
      return c.json({ error: "Team not found" }, 404);
    }

    const nextName = normalizeTeamName(parsed.data.name);
    const teams = await serializeTeams();
    if (
      teams.some((team) => team.id !== teamId && team.name.toLowerCase() === nextName.toLowerCase())
    ) {
      return c.json({ error: "Team name already exists" }, 400);
    }

    const normalized = normalizeTeamForStorage(
      {
        ...existing,
        ...parsed.data,
      },
      existing.createdBy || user.id,
    );
    const updated = {
      ...existing,
      ...normalized,
      id: teamId,
      createdBy: existing.createdBy || user.id,
      createdAt: existing.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    await kv.set(`team:${teamId}`, updated);
    const legacyKeys = keys.filter((key) => key !== `team:${teamId}`);
    if (legacyKeys.length > 0) await kv.mdel(legacyKeys);

    if (existing.name !== updated.name) {
      await replaceTeamInUsers(existing.name, updated.name);
      await replaceTeamInProjects(existing.name, updated.name);
    }

    const refreshed = await serializeTeams();
    const team = refreshed.find((entry) => entry.id === teamId);
    return c.json({ team });
  } catch (error) {
    console.error("Update team error:", error);
    return c.json({ error: "Failed to update team" }, 500);
  }
});

app.put("/server/teams/:id/members", async (c) => {
  try {
    const user = await getAuthUser(c);
    if (!user?.id) return c.json({ error: "Unauthorized" }, 401);
    const role = getRoleFromUser(user);
    if (!canManageTeams(role)) return c.json({ error: "Forbidden" }, 403);

    await ensureStoredTeams(await collectKnownTeamNames(), user.id);
    const teamId = c.req.param("id");
    const parsed = TeamMembersPayloadSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json({ error: parsed.error.flatten() }, 400);
    }

    const keys = await findTeamStorageKeys(teamId);
    if (keys.length === 0) {
      return c.json({ error: "Team not found" }, 404);
    }
    const existingRaw = await kv.get(keys[0]);
    const existing = normalizeTeamRecord(unwrapStoredValue(existingRaw));
    if (!existing) {
      return c.json({ error: "Team not found" }, 404);
    }

    await setTeamMembers(existing.name, normalizeStringArray(parsed.data.memberIds));
    const teams = await serializeTeams();
    const team = teams.find((entry) => entry.id === teamId);
    return c.json({ team });
  } catch (error) {
    console.error("Update team members error:", error);
    return c.json({ error: "Failed to update team members" }, 500);
  }
});

app.delete("/server/teams/:id", async (c) => {
  try {
    const user = await getAuthUser(c);
    if (!user?.id) return c.json({ error: "Unauthorized" }, 401);
    const role = getRoleFromUser(user);
    if (!canManageTeams(role)) return c.json({ error: "Forbidden" }, 403);

    await ensureStoredTeams(await collectKnownTeamNames(), user.id);
    const teamId = c.req.param("id");
    const teams = await serializeTeams();
    const team = teams.find((entry) => entry.id === teamId);
    if (!team) {
      return c.json({ error: "Team not found" }, 404);
    }
    if (isDefaultTeamName(team.name)) {
      return c.json({ error: "Default teams cannot be deleted" }, 400);
    }

    const keys = await findTeamStorageKeys(teamId);
    if (keys.length > 0) {
      await kv.mdel(keys);
    } else {
      // Virtual teams can still be removed by name from users/projects.
      const storedTeams = await readTeams();
      const targetName = normalizeTeamName(team.name).toLowerCase();
      const matchingStoredKeys = storedTeams
        .filter((entry) => normalizeTeamName(entry.name).toLowerCase() === targetName)
        .map((entry) => `team:${entry.id}`);
      if (matchingStoredKeys.length > 0) {
        await kv.mdel(matchingStoredKeys);
      }
    }
    await replaceTeamInUsers(team.name, null);
    await replaceTeamInProjects(team.name, null);

    return c.json({ success: true });
  } catch (error) {
    console.error("Delete team error:", error);
    return c.json({ error: "Failed to delete team" }, 500);
  }
});

// ==================== PROJECT ROUTES ====================

// Get all projects for a user
app.get("/server/projects", async (c) => {
  try {
    const user = await getAuthUser(c);
    if (!user?.id) return c.json({ error: "Unauthorized" }, 401);

    const role = getRoleFromUser(user);
    const [directory, storedProjects] = await Promise.all([
      getUserDirectoryFast(),
      readProjects(),
    ]);
    const projects = storedProjects
      .filter((project) => canViewProject(project, user, role))
      .sort((a, b) => {
        const aTs = new Date(a.updatedAt || a.createdAt || 0).getTime();
        const bTs = new Date(b.updatedAt || b.createdAt || 0).getTime();
        return bTs - aTs;
      })
      .map((project) => serializeProject(project, directory));

    const groupedServerSide = projects.length > 1000;
    const clientGroups = groupedServerSide ? buildClientGroups(projects) : undefined;

    return c.json({ projects, groupedServerSide, clientGroups });
  } catch (err) {
    console.error("Get projects error:", err);
    return c.json({ error: 'Failed to fetch projects' }, 500);
  }
});

// Read EWS workbooks linked to projects visible to the signed-in user.
app.get("/server/projects/:id/ews", async (c) => {
  try {
    const user = await getAuthUser(c);
    if (!user?.id) return c.json({ error: "Unauthorized" }, 401);

    const projectId = c.req.param("id");
    const projectKeys = await findProjectStorageKeys(projectId);
    if (projectKeys.length === 0) return c.json({ error: "Project not found" }, 404);
    const project = normalizeProjectRecord(unwrapStoredValue(await kv.get(projectKeys[0])));
    if (!project) return c.json({ error: "Project not found" }, 404);
    if (!canViewProject(project, user, getRoleFromUser(user))) return c.json({ error: "Forbidden" }, 403);

    // KV rows may contain a JSON-serialized string from earlier writes. Normalize
    // it the same way as projects and activity before reading workbook fields.
    const stored = unwrapStoredValue(await kv.get(`ews:file:${projectId}`));
    if (!stored || typeof stored.fileBase64 !== "string") return c.json({ ews: null });
    const productIndex = unwrapStoredValue(await kv.get(`ews:products:${projectId}`));
    const directory = await getUserDirectoryFast();
    return c.json({
      ews: {
        fileName: stored.fileName,
        mimeType: stored.mimeType,
        fileBase64: stored.fileBase64,
        updatedAt: stored.updatedAt,
        revision: typeof stored.revision === "number" ? stored.revision : 1,
        updatedByName: resolveUserName(stored.updatedBy || "", directory, ""),
        productCount: Array.isArray(productIndex?.products) ? productIndex.products.length : 0,
      },
    });
  } catch (error) {
    console.error("Get project EWS error:", error);
    return c.json({ error: "Failed to fetch the EWS workbook" }, 500);
  }
});

// Replace the EWS workbook and its searchable Brand/Model index.
app.put("/server/projects/:id/ews", async (c) => {
  try {
    const user = await getAuthUser(c);
    if (!user?.id) return c.json({ error: "Unauthorized" }, 401);

    const projectId = c.req.param("id");
    const projectKeys = await findProjectStorageKeys(projectId);
    if (projectKeys.length === 0) return c.json({ error: "Project not found" }, 404);
    const project = normalizeProjectRecord(unwrapStoredValue(await kv.get(projectKeys[0])));
    if (!project) return c.json({ error: "Project not found" }, 404);
    if (!canEditProject(project, user, getRoleFromUser(user))) return c.json({ error: "Forbidden" }, 403);

    const parsed = EwsPayloadSchema.safeParse(await c.req.json());
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);
    const fileName = parsed.data.fileName.split(/[\\/]/).pop() || "EWS.xlsx";
    const updatedAt = new Date().toISOString();
    const previousEws = unwrapStoredValue(await kv.get(`ews:file:${projectId}`));
    const revision = (typeof previousEws?.revision === "number" ? previousEws.revision : previousEws ? 1 : 0) + 1;
    await kv.set(`ews:file:${projectId}`, {
      projectId,
      fileName,
      mimeType: parsed.data.mimeType,
      fileBase64: parsed.data.fileBase64,
      updatedAt,
      updatedBy: user.id,
      revision,
    });
    await kv.set(`ews:products:${projectId}`, {
      projectId,
      products: parsed.data.products,
      updatedAt,
    });
    await appendProjectActivity(
      projectId,
      user,
      "ews_saved",
      `Saved EWS workbook revision ${revision} with ${parsed.data.products.length} indexed brand/model lines.`,
    );

    return c.json({
      ews: {
        fileName,
        mimeType: parsed.data.mimeType,
        updatedAt,
        revision,
        updatedByName: user.user_metadata?.name || user.email || "User",
        productCount: parsed.data.products.length,
      },
    });
  } catch (error) {
    console.error("Save project EWS error:", error);
    return c.json({ error: "Failed to save the EWS workbook" }, 500);
  }
});

app.get("/server/projects/:id/activity", async (c) => {
  try {
    const user = await getAuthUser(c);
    if (!user?.id) return c.json({ error: "Unauthorized" }, 401);
    const projectId = c.req.param("id");
    const projectKeys = await findProjectStorageKeys(projectId);
    if (projectKeys.length === 0) return c.json({ error: "Project not found" }, 404);
    const project = normalizeProjectRecord(unwrapStoredValue(await kv.get(projectKeys[0])));
    if (!project) return c.json({ error: "Project not found" }, 404);
    if (!canViewProject(project, user, getRoleFromUser(user))) return c.json({ error: "Forbidden" }, 403);
    const stored = unwrapStoredValue(await kv.get(`project-activity:${projectId}`));
    const events = Array.isArray(stored?.events) ? stored.events.slice(-100).reverse() : [];
    return c.json({ events });
  } catch (error) {
    console.error("Get project activity error:", error);
    return c.json({ error: "Failed to fetch project activity" }, 500);
  }
});

// Portfolio view of Brand/Model lines across visible projects and proposals.
app.get("/server/brand-models", async (c) => {
  try {
    const user = await getAuthUser(c);
    if (!user?.id) return c.json({ error: "Unauthorized" }, 401);

    const role = getRoleFromUser(user);
    const visibleProjects = (await readProjects()).filter((project) => canViewProject(project, user, role));
    const projectById = new Map(visibleProjects.map((project) => [project.id, project]));
    const productRecords = await kv.getByPrefix("ews:products:");
    const products = productRecords.flatMap((row) => {
      const record = unwrapStoredValue(row);
      const project = projectById.get(record?.projectId);
      if (!project || !Array.isArray(record?.products)) return [];
      return record.products
        .filter((item: any) => typeof item?.brand === "string" && typeof item?.model === "string")
        .map((item: any) => ({
          brand: item.brand,
          model: item.model,
          partNumber: typeof item.partNumber === "string" ? item.partNumber : "",
          quantity: typeof item.quantity === "number" && Number.isFinite(item.quantity) ? item.quantity : null,
          unit: typeof item.unit === "string" ? item.unit : "",
          sheetName: typeof item.sheetName === "string" ? item.sheetName : "",
          rowNumber: typeof item.rowNumber === "number" ? item.rowNumber : 1,
          projectId: project.id,
          projectName: project.projectName,
          client: project.client,
          projectType: project.projectType === "proposal" ? "proposal" : "project",
          sourceType: project.projectType === "proposal" ? "Proposed" : "Sold",
          ewsUpdatedAt: typeof record.updatedAt === "string" ? record.updatedAt : "",
        }));
    });
    products.sort((left: any, right: any) =>
      left.brand.localeCompare(right.brand) ||
      left.model.localeCompare(right.model) ||
      left.projectName.localeCompare(right.projectName),
    );
    return c.json({ products });
  } catch (error) {
    console.error("Get brand and model portfolio error:", error);
    return c.json({ error: "Failed to fetch the Brand & Model portfolio" }, 500);
  }
});

// Create new project
app.post("/server/projects/with-ews", async (c) => {
  let projectId = "";
  try {
    const user = await getAuthUser(c);
    if (!user?.id) return c.json({ error: "Unauthorized" }, 401);
    if (!canCreateProject(getRoleFromUser(user))) return c.json({ error: "Forbidden" }, 403);
    const parsed = z.object({ project: ProjectPayloadSchema, ews: EwsPayloadSchema }).safeParse(await c.req.json());
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);

    projectId = crypto.randomUUID();
    const now = new Date().toISOString();
    const projectData = {
      ...normalizeProjectForStorage(parsed.data.project, user.id),
      id: projectId,
      createdBy: user.id,
      createdAt: now,
      updatedAt: now,
    };
    const fileName = parsed.data.ews.fileName.split(/[\\/]/).pop() || "EWS.xlsx";
    const ewsRecord = {
      projectId,
      fileName,
      mimeType: parsed.data.ews.mimeType,
      fileBase64: parsed.data.ews.fileBase64,
      updatedAt: now,
      updatedBy: user.id,
      revision: 1,
    };
    await kv.set(`project:${projectId}`, projectData);
    await kv.set(`ews:file:${projectId}`, ewsRecord);
    await kv.set(`ews:products:${projectId}`, { projectId, products: parsed.data.ews.products, updatedAt: now });
    await appendProjectActivity(projectId, user, "created_with_ews", `Created ${parsed.data.project.projectType} with EWS workbook revision 1 and ${parsed.data.ews.products.length} indexed brand/model lines.`);

    const directory = await getUserDirectoryFast();
    const normalizedRecord = normalizeProjectRecord(projectData);
    if (!normalizedRecord) throw new Error("Failed to normalize project data");
    return c.json({
      project: serializeProject(normalizedRecord, directory),
      ews: { fileName, mimeType: parsed.data.ews.mimeType, updatedAt: now, revision: 1, productCount: parsed.data.ews.products.length },
    }, 201);
  } catch (error) {
    if (projectId) {
      await kv.mdel([`project:${projectId}`, `ews:file:${projectId}`, `ews:products:${projectId}`, `project-activity:${projectId}`]).catch(() => {});
    }
    console.error("Create project with EWS error:", error);
    return c.json({ error: "Failed to create the project and attach its EWS workbook" }, 500);
  }
});

app.post("/server/projects", async (c) => {
  try {
    const user = await getAuthUser(c);
    if (!user?.id) return c.json({ error: "Unauthorized" }, 401);
    const role = getRoleFromUser(user);
    if (!canCreateProject(role)) return c.json({ error: "Forbidden" }, 403);

    const parsed = ProjectPayloadSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json({ error: parsed.error.flatten() }, 400);
    }

    const projectId = crypto.randomUUID();
    const normalized = normalizeProjectForStorage(parsed.data, user.id);
    const projectData = {
      ...normalized,
      id: projectId,
      createdBy: user.id,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    await kv.set(`project:${projectId}`, projectData);
    await appendProjectActivity(projectId, user, "project_created", "Created project record.");
    const directory = await getUserDirectoryFast();
    const normalizedRecord = normalizeProjectRecord(projectData);
    if (!normalizedRecord) {
      return c.json({ error: "Failed to normalize project data" }, 500);
    }
    return c.json({ project: serializeProject(normalizedRecord, directory) });
  } catch (err) {
    console.error("Create project error:", err);
    return c.json({ error: 'Failed to create project' }, 500);
  }
});

app.post("/server/projects/:id/convert", async (c) => {
  try {
    const user = await getAuthUser(c);
    if (!user?.id) return c.json({ error: "Unauthorized" }, 401);
    const role = getRoleFromUser(user);
    const projectId = c.req.param("id");
    const existingKeys = await findProjectStorageKeys(projectId);
    if (existingKeys.length === 0) return c.json({ error: "Proposal not found" }, 404);
    const existing = normalizeProjectRecord(unwrapStoredValue(await kv.get(existingKeys[0])));
    if (!existing) return c.json({ error: "Proposal not found" }, 404);
    if (!canEditProject(existing, user, role)) return c.json({ error: "Forbidden" }, 403);
    if (existing.projectType !== "proposal") return c.json({ error: "Only proposals can be converted" }, 409);
    if (existing.proposalStage !== "Won") return c.json({ error: "Move this proposal to Won before converting it" }, 409);

    const now = new Date().toISOString();
    const canonicalKey = `project:${projectId}`;
    const converted = {
      ...existing,
      projectType: "project",
      project_type: "project",
      proposalStage: "Won",
      proposal_stage: "Won",
      status: "Not Started",
      progress: 0,
      updatedAt: now,
    };
    await kv.set(canonicalKey, converted);
    const legacyKeys = existingKeys.filter((key) => key !== canonicalKey);
    if (legacyKeys.length > 0) await kv.mdel(legacyKeys);
    await appendProjectActivity(projectId, user, "proposal_converted", "Converted won proposal to a tracked project; EWS and related records stayed linked.");
    const directory = await getUserDirectoryFast();
    const normalized = normalizeProjectRecord(converted);
    return c.json({ project: normalized ? serializeProject(normalized, directory) : converted });
  } catch (error) {
    console.error("Convert proposal error:", error);
    return c.json({ error: "Failed to convert proposal to project" }, 500);
  }
});

// Update project
app.put("/server/projects/:id", async (c) => {
  try {
    const user = await getAuthUser(c);
    if (!user?.id) return c.json({ error: "Unauthorized" }, 401);
    const role = getRoleFromUser(user);

    const projectId = c.req.param("id");
    const parsed = ProjectPayloadSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json({ error: parsed.error.flatten() }, 400);
    }

    const existingKeys = await findProjectStorageKeys(projectId);
    if (existingKeys.length === 0) {
      return c.json({ error: "Project not found" }, 404);
    }

    const existingRaw = await kv.get(existingKeys[0]);
    const existing = normalizeProjectRecord(unwrapStoredValue(existingRaw));
    if (!existing) {
      return c.json({ error: "Project not found" }, 404);
    }
    if (!canEditProject(existing, user, role)) {
      return c.json({ error: "Forbidden" }, 403);
    }

    const normalized = normalizeProjectForStorage(parsed.data, existing.createdBy || user.id);
    const updatedProject = {
      ...existing,
      ...normalized,
      id: projectId,
      createdBy: existing.createdBy || user.id,
      createdAt: existing.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    const canonicalKey = `project:${projectId}`;
    await kv.set(canonicalKey, updatedProject);
    if (existing.projectType === "proposal" && existing.proposalStage !== normalized.proposal_stage) {
      await appendProjectActivity(projectId, user, "proposal_stage_changed", `Proposal stage changed from ${existing.proposalStage} to ${normalized.proposal_stage}.`);
    }
    const legacyKeys = existingKeys.filter((key) => key !== canonicalKey);
    if (legacyKeys.length > 0) {
      await kv.mdel(legacyKeys);
    }

    const directory = await getUserDirectoryFast();
    const normalizedRecord = normalizeProjectRecord(updatedProject);
    if (!normalizedRecord) {
      return c.json({ error: "Failed to normalize project data" }, 500);
    }
    return c.json({ project: serializeProject(normalizedRecord, directory) });
  } catch (err) {
    console.error("Update project error:", err);
    return c.json({ error: 'Failed to update project' }, 500);
  }
});

// Add project note
app.post("/server/projects/:id/notes", async (c) => {
  try {
    const user = await getAuthUser(c);
    if (!user?.id) return c.json({ error: "Unauthorized" }, 401);

    const role = getRoleFromUser(user);
    const projectId = c.req.param("id");
    const parsed = ProjectNotePayloadSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json({ error: parsed.error.flatten() }, 400);
    }

    const existingKeys = await findProjectStorageKeys(projectId);
    if (existingKeys.length === 0) {
      return c.json({ error: "Project not found" }, 404);
    }

    const existingRaw = await kv.get(existingKeys[0]);
    const existing = normalizeProjectRecord(unwrapStoredValue(existingRaw));
    if (!existing) {
      return c.json({ error: "Project not found" }, 404);
    }
    if (!canViewProject(existing, user, role)) {
      return c.json({ error: "Forbidden" }, 403);
    }

    const noteEntry = {
      id: crypto.randomUUID(),
      body: parsed.data.note.trim(),
      createdBy: user.id,
      createdByName: user.user_metadata?.name || user.email || "User",
      createdAt: new Date().toISOString(),
    };
    const normalized = normalizeProjectForStorage(
      {
        ...existing,
        notes: [...(Array.isArray(existing.notes) ? existing.notes : []), noteEntry],
      },
      existing.createdBy || user.id,
    );
    const updatedProject = {
      ...existing,
      ...normalized,
      id: projectId,
      createdBy: existing.createdBy || user.id,
      createdAt: existing.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    const canonicalKey = `project:${projectId}`;
    await kv.set(canonicalKey, updatedProject);
    const legacyKeys = existingKeys.filter((key) => key !== canonicalKey);
    if (legacyKeys.length > 0) {
      await kv.mdel(legacyKeys);
    }

    const directory = await getUserDirectoryFast();
    const normalizedRecord = normalizeProjectRecord(updatedProject);
    if (!normalizedRecord) {
      return c.json({ error: "Failed to normalize project data" }, 500);
    }
    return c.json({ project: serializeProject(normalizedRecord, directory) });
  } catch (err) {
    console.error("Add project note error:", err);
    return c.json({ error: "Failed to add note" }, 500);
  }
});

// Delete project
app.delete("/server/projects/:id", async (c) => {
  try {
    const user = await getAuthUser(c);
    if (!user?.id) return c.json({ error: "Unauthorized" }, 401);
    const role = getRoleFromUser(user);

    const projectId = c.req.param("id");
    const projectKeys = await findProjectStorageKeys(projectId);
    if (projectKeys.length === 0) {
      return c.json({ error: "Project not found" }, 404);
    }

    const existingRaw = await kv.get(projectKeys[0]);
    const existing = normalizeProjectRecord(unwrapStoredValue(existingRaw));
    if (!existing) {
      return c.json({ error: "Project not found" }, 404);
    }
    if (!canDeleteProject(existing, user, role)) {
      return c.json({ error: "Forbidden" }, 403);
    }

    await kv.mdel([
      ...projectKeys,
      `ews:file:${projectId}`,
      `ews:products:${projectId}`,
      `project-activity:${projectId}`,
    ]);

    const tasks = await kv.getByPrefix("task:");
    const taskKeys = tasks
      .filter((row) => normalizeTaskRecord(unwrapStoredValue(row))?.projectId === projectId)
      .map((row) => row?.key)
      .filter((key): key is string => typeof key === "string" && key.length > 0);

    if (taskKeys.length > 0) {
      await kv.mdel(taskKeys);
    }

    return c.json({ success: true });
  } catch (err) {
    console.error("Delete project error:", err);
    return c.json({ error: 'Failed to delete project' }, 500);
  }
});

// ==================== TASK ROUTES ====================

// Get all tasks for a user
app.get("/server/tasks", async (c) => {
  try {
    const user = await getAuthUser(c);
    if (!user?.id) return c.json({ error: "Unauthorized" }, 401);

    const role = getRoleFromUser(user);
    const directory = await getUserDirectoryFast();
    const projects = (await readProjects()).filter((project) => canViewProject(project, user, role));
    const projectMap = projects.reduce((acc, project) => {
      acc[project.id] = project;
      return acc;
    }, {} as Record<string, any>);

    const tasks = (await readTasks())
      .filter((task) => projectMap[task.projectId])
      .filter((task) => canViewTask(task, projectMap[task.projectId], user, role))
      .sort((a, b) => {
        const aTs = new Date(a.updatedAt || a.createdAt || 0).getTime();
        const bTs = new Date(b.updatedAt || b.createdAt || 0).getTime();
        return bTs - aTs;
      })
      .map((task) => serializeTask(task, projectMap, directory));

    return c.json({ tasks });
  } catch (err) {
    console.error("Get tasks error:", err);
    return c.json({ error: 'Failed to fetch tasks' }, 500);
  }
});

// Create new task
app.post("/server/tasks", async (c) => {
  try {
    const user = await getAuthUser(c);
    if (!user?.id) return c.json({ error: "Unauthorized" }, 401);
    const role = getRoleFromUser(user);
    if (!canCreateTask(role)) return c.json({ error: "Forbidden" }, 403);

    const parsed = TaskPayloadSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json({ error: parsed.error.flatten() }, 400);
    }

    const projects = await readProjects();
    const project = projects.find((entry) => entry.id === parsed.data.projectId);
    if (!project) {
      return c.json({ error: "Project not found" }, 404);
    }
    if (!canViewProject(project, user, role)) {
      return c.json({ error: "Forbidden" }, 403);
    }

    const taskId = crypto.randomUUID();
    const existingTasks = await readTasks();
    const normalized = normalizeTaskForStorage(parsed.data);
    normalized.taskId = normalized.taskId || generateTaskIdentifier(existingTasks, normalized.projectId);
    if (role === "user" && normalized.visibleUserIds.length === 0) {
      const sameTeamMemberIds = await resolveTeamMemberIds(project);
      normalized.visibleUserIds = normalizeStringArray([
        ...sameTeamMemberIds,
        normalized.assignedTo,
        normalized.requestedBy,
        user.id,
      ]);
    }
    const taskData = {
      ...normalized,
      id: taskId,
      createdBy: user.id,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    await kv.set(`task:${taskId}`, taskData);
    const directory = await getUserDirectoryFast();
    const projectMap = projects.reduce((acc, project) => {
      acc[project.id] = project;
      return acc;
    }, {} as Record<string, any>);
    return c.json({ task: serializeTask(taskData, projectMap, directory) });
  } catch (err) {
    console.error("Create task error:", err);
    return c.json({ error: 'Failed to create task' }, 500);
  }
});

// Update task
app.put("/server/tasks/:id", async (c) => {
  try {
    const user = await getAuthUser(c);
    if (!user?.id) return c.json({ error: "Unauthorized" }, 401);
    const role = getRoleFromUser(user);

    const taskId = c.req.param("id");
    const parsed = TaskPayloadSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json({ error: parsed.error.flatten() }, 400);
    }

    const existingKeys = await findTaskStorageKeys(taskId);
    if (existingKeys.length === 0) {
      return c.json({ error: "Task not found" }, 404);
    }

    const existingRaw = await kv.get(existingKeys[0]);
    const existing = normalizeTaskRecord(unwrapStoredValue(existingRaw));
    if (!existing) {
      return c.json({ error: "Task not found" }, 404);
    }

    const projects = await readProjects();
    const targetProject = projects.find((project) => project.id === parsed.data.projectId);
    if (!targetProject) {
      return c.json({ error: "Project not found" }, 404);
    }
    const currentProject = projects.find((project) => project.id === existing.projectId);
    if (!currentProject) {
      return c.json({ error: "Project not found" }, 404);
    }
    if (!canEditTask(existing, currentProject, user, role)) {
      return c.json({ error: "Forbidden" }, 403);
    }
    if (!canViewProject(targetProject, user, role)) {
      return c.json({ error: "Forbidden" }, 403);
    }

    const normalized = normalizeTaskForStorage(parsed.data);
    normalized.taskId = normalized.taskId || existing.taskId || generateTaskIdentifier(await readTasks(), normalized.projectId);
    if (role === "user" && normalized.visibleUserIds.length === 0) {
      const sameTeamMemberIds = await resolveTeamMemberIds(targetProject);
      normalized.visibleUserIds = normalizeStringArray([
        ...sameTeamMemberIds,
        normalized.assignedTo,
        normalized.requestedBy,
        existing.createdBy || user.id,
      ]);
    }
    const updatedTask = {
      ...existing,
      ...normalized,
      id: taskId,
      createdBy: existing.createdBy || user.id,
      createdAt: existing.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    const canonicalKey = `task:${taskId}`;
    await kv.set(canonicalKey, updatedTask);
    const legacyKeys = existingKeys.filter((key) => key !== canonicalKey);
    if (legacyKeys.length > 0) {
      await kv.mdel(legacyKeys);
    }

    const directory = await getUserDirectoryFast();
    const projectMap = projects.reduce((acc, project) => {
      acc[project.id] = project;
      return acc;
    }, {} as Record<string, any>);
    return c.json({ task: serializeTask(updatedTask, projectMap, directory) });
  } catch (err) {
    console.error("Update task error:", err);
    return c.json({ error: 'Failed to update task' }, 500);
  }
});

// Delete task
app.delete("/server/tasks/:id", async (c) => {
  try {
    const user = await getAuthUser(c);
    if (!user?.id) return c.json({ error: "Unauthorized" }, 401);
    const role = getRoleFromUser(user);

    const taskId = c.req.param("id");
    const keys = await findTaskStorageKeys(taskId);
    if (keys.length === 0) {
      return c.json({ error: "Task not found" }, 404);
    }

    const existingRaw = await kv.get(keys[0]);
    const existing = normalizeTaskRecord(unwrapStoredValue(existingRaw));
    if (!existing) {
      return c.json({ error: "Task not found" }, 404);
    }

    const projects = await readProjects();
    const project = projects.find((entry) => entry.id === existing.projectId);
    if (!project) {
      return c.json({ error: "Project not found" }, 404);
    }
    if (!canDeleteTask(existing, project, user, role)) {
      return c.json({ error: "Forbidden" }, 403);
    }

    await kv.mdel(keys);
    return c.json({ success: true });
  } catch (err) {
    console.error("Delete task error:", err);
    return c.json({ error: 'Failed to delete task' }, 500);
  }
});

// ==================== AV SCHEDULE ROUTES ====================

app.get("/server/av-schedule", async (c) => {
  try {
    const user = await getAuthUser(c);
    if (!user?.id) return c.json({ error: "Unauthorized" }, 401);
    const role = getRoleFromUser(user);
    if (!canViewAvSchedule(user, role)) return c.json({ error: "Forbidden" }, 403);

    const directory = await getUserDirectoryFast();
    const entries = (await readAvSchedules())
      .sort((a, b) => {
        const byDate = b.date.localeCompare(a.date);
        if (byDate !== 0) return byDate;
        const aTs = new Date(a.updatedAt || a.createdAt || 0).getTime();
        const bTs = new Date(b.updatedAt || b.createdAt || 0).getTime();
        return bTs - aTs;
      })
      .map((entry) => serializeAvSchedule(entry, directory));

    return c.json({ entries });
  } catch (err) {
    console.error("Get AV schedule error:", err);
    return c.json({ error: "Failed to fetch AV schedule" }, 500);
  }
});

app.post("/server/av-schedule", async (c) => {
  try {
    const user = await getAuthUser(c);
    if (!user?.id) return c.json({ error: "Unauthorized" }, 401);
    const role = getRoleFromUser(user);
    if (!canViewAvSchedule(user, role)) return c.json({ error: "Forbidden" }, 403);

    const parsed = AvSchedulePayloadSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json({ error: parsed.error.flatten() }, 400);
    }

    const payload = parsed.data;
    const existing = (await readAvSchedules()).find(
      (entry) => entry.userId === user.id && entry.date === payload.date,
    );

    const entryId = existing?.id || crypto.randomUUID();
    const nextEntry = normalizeAvScheduleRecord({
      ...(existing || {}),
      id: entryId,
      userId: user.id,
      date: payload.date,
      whereabouts: payload.whereabouts,
      workMode: payload.workMode,
      note: payload.note || "",
      createdAt: existing?.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    if (!nextEntry) {
      return c.json({ error: "Invalid schedule payload" }, 400);
    }

    await kv.set(`av-schedule:${entryId}`, nextEntry);
    const directory = await getUserDirectoryFast();
    return c.json({ entry: serializeAvSchedule(nextEntry, directory) });
  } catch (err) {
    console.error("Create AV schedule error:", err);
    return c.json({ error: "Failed to save AV schedule" }, 500);
  }
});

app.put("/server/av-schedule/:id", async (c) => {
  try {
    const user = await getAuthUser(c);
    if (!user?.id) return c.json({ error: "Unauthorized" }, 401);
    const role = getRoleFromUser(user);
    if (!canViewAvSchedule(user, role)) return c.json({ error: "Forbidden" }, 403);

    const entryId = c.req.param("id");
    const parsed = AvSchedulePayloadSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json({ error: parsed.error.flatten() }, 400);
    }

    const keys = await findAvScheduleStorageKeys(entryId);
    if (keys.length === 0) {
      return c.json({ error: "Schedule entry not found" }, 404);
    }

    const existingRaw = await kv.get(keys[0]);
    const existing = normalizeAvScheduleRecord(unwrapStoredValue(existingRaw));
    if (!existing) {
      return c.json({ error: "Schedule entry not found" }, 404);
    }
    if (!canManageAvScheduleEntry(existing, user, role)) {
      return c.json({ error: "Forbidden" }, 403);
    }

    const nextEntry = normalizeAvScheduleRecord({
      ...existing,
      date: parsed.data.date,
      whereabouts: parsed.data.whereabouts,
      workMode: parsed.data.workMode,
      note: parsed.data.note || "",
      updatedAt: new Date().toISOString(),
    });
    if (!nextEntry) {
      return c.json({ error: "Invalid schedule payload" }, 400);
    }

    const canonicalKey = `av-schedule:${entryId}`;
    await kv.set(canonicalKey, nextEntry);
    const legacyKeys = keys.filter((key) => key !== canonicalKey);
    if (legacyKeys.length > 0) {
      await kv.mdel(legacyKeys);
    }

    const directory = await getUserDirectoryFast();
    return c.json({ entry: serializeAvSchedule(nextEntry, directory) });
  } catch (err) {
    console.error("Update AV schedule error:", err);
    return c.json({ error: "Failed to update AV schedule" }, 500);
  }
});

app.delete("/server/av-schedule/:id", async (c) => {
  try {
    const user = await getAuthUser(c);
    if (!user?.id) return c.json({ error: "Unauthorized" }, 401);
    const role = getRoleFromUser(user);
    if (!canViewAvSchedule(user, role)) return c.json({ error: "Forbidden" }, 403);

    const entryId = c.req.param("id");
    const keys = await findAvScheduleStorageKeys(entryId);
    if (keys.length === 0) {
      return c.json({ error: "Schedule entry not found" }, 404);
    }

    const existingRaw = await kv.get(keys[0]);
    const existing = normalizeAvScheduleRecord(unwrapStoredValue(existingRaw));
    if (!existing) {
      return c.json({ error: "Schedule entry not found" }, 404);
    }
    if (!canManageAvScheduleEntry(existing, user, role)) {
      return c.json({ error: "Forbidden" }, 403);
    }

    await kv.mdel(keys);
    return c.json({ success: true });
  } catch (err) {
    console.error("Delete AV schedule error:", err);
    return c.json({ error: "Failed to delete AV schedule" }, 500);
  }
});

// ==================== TICKET ROUTES ====================

app.get("/server/tickets/settings", async (c) => {
  try {
    const user = await getAuthUser(c);
    if (!user?.id) return c.json({ error: "Unauthorized" }, 401);
    const settings = await readTicketSettings();
    return c.json(settings);
  } catch (err) {
    console.error("Get ticket settings error:", err);
    return c.json({ error: "Failed to fetch ticket settings" }, 500);
  }
});

app.get("/server/tickets/notifications", async (c) => {
  try {
    const user = await getAuthUser(c);
    if (!user?.id) return c.json({ error: "Unauthorized" }, 401);
    const notifications = await readTicketNotifications(user.id);
    return c.json({ notifications });
  } catch (err) {
    console.error("Get ticket notifications error:", err);
    return c.json({ error: "Failed to fetch ticket notifications" }, 500);
  }
});

app.put("/server/tickets/notifications/:id/read", async (c) => {
  try {
    const user = await getAuthUser(c);
    if (!user?.id) return c.json({ error: "Unauthorized" }, 401);
    const targetId = c.req.param("id");
    const records = await readTicketNotifications(user.id);
    const existing = records.find((entry: any) => entry.id === targetId);
    if (!existing) return c.json({ error: "Notification not found" }, 404);
    const next = { ...existing, readAt: new Date().toISOString() };
    await kv.set(`ticket-notification:${user.id}:${existing.createdAt}:${existing.id}`, next);
    return c.json({ notification: next });
  } catch (err) {
    console.error("Mark notification read error:", err);
    return c.json({ error: "Failed to update notification" }, 500);
  }
});

app.put("/server/tickets/settings", async (c) => {
  try {
    const user = await getAuthUser(c);
    if (!user?.id) return c.json({ error: "Unauthorized" }, 401);
    const role = getRoleFromUser(user);
    if (role !== "admin") return c.json({ error: "Forbidden" }, 403);

    const parsed = TicketSettingsSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json({ error: parsed.error.flatten() }, 400);
    }

    const payload = {
      categories: parsed.data.categories.map((entry) => ({
        id: entry.id || `cat-${crypto.randomUUID().slice(0, 8)}`,
        name: sanitizeText(entry.name, 100),
        subcategories: normalizeStringArray(entry.subcategories).map((value) => sanitizeText(value, 120)),
        isActive: entry.isActive !== false,
      })),
      slaRules: parsed.data.slaRules,
    };

    await kv.set("settings:tickets", payload);
    return c.json(payload);
  } catch (err) {
    console.error("Update ticket settings error:", err);
    return c.json({ error: "Failed to update ticket settings" }, 500);
  }
});

app.get("/server/tickets", async (c) => {
  try {
    const user = await getAuthUser(c);
    if (!user?.id) return c.json({ error: "Unauthorized" }, 401);
    const role = getRoleFromUser(user);
    const directory = await getUserDirectoryFast();

    const query = c.req.query();
    const page = Math.max(1, Number(query.page || 1) || 1);
    const pageSize = Math.max(1, Math.min(100, Number(query.pageSize || 25) || 25));
    const search = sanitizeText(query.search || "", 100).toLowerCase();
    const statusFilter = sanitizeText(query.status || "", 50);
    const priorityFilter = sanitizeText(query.priority || "", 50);
    const assignedAgentFilter = sanitizeText(query.assignedAgentId || "", 100);
    const categoryFilter = sanitizeText(query.category || "", 100);
    const queueMode = sanitizeText(query.queue || "", 30).toLowerCase();
    const sortBy = sanitizeText(query.sortBy || "createdAt", 30);
    const sortOrder = sanitizeText(query.sortOrder || "desc", 10).toLowerCase() === "asc" ? "asc" : "desc";
    const mineOnly = String(query.mine || "").toLowerCase() === "true";

    let records = (await readTickets())
      .filter((ticket) => canViewTicket(ticket, user, role))
      .map((ticket) => {
        computeTicketSlaFlags(ticket);
        return ticket;
      });

    if (mineOnly) {
      records = records.filter((ticket) => ticket.requesterId === user.id || ticket.assignedAgentId === user.id);
    }
    if (statusFilter) {
      records = records.filter((ticket) => ticket.status === statusFilter);
    }
    if (priorityFilter) {
      records = records.filter((ticket) => ticket.priority === priorityFilter);
    }
    if (assignedAgentFilter) {
      records = records.filter((ticket) => ticket.assignedAgentId === assignedAgentFilter);
    }
    if (categoryFilter) {
      records = records.filter((ticket) => ticket.category === categoryFilter);
    }
    if (search) {
      records = records.filter((ticket) =>
        ticket.ticketNumber.toLowerCase().includes(search) ||
        ticket.title.toLowerCase().includes(search) ||
        ticket.description.toLowerCase().includes(search) ||
        (ticket.address || "").toLowerCase().includes(search) ||
        (ticket.soNumber || "").toLowerCase().includes(search) ||
        (ticket.category || "").toLowerCase().includes(search),
      );
    }

    if (queueMode === "breached") {
      records = records.filter((ticket) => ticket.sla.firstResponseStatus === "Breached" || ticket.sla.resolutionStatus === "Breached");
    } else if (queueMode === "at-risk") {
      records = records.filter((ticket) =>
        ticket.sla.firstResponseStatus === "At Risk" ||
        ticket.sla.resolutionStatus === "At Risk" ||
        ticket.sla.firstResponseStatus === "Breached" ||
        ticket.sla.resolutionStatus === "Breached");
    }

    records.sort((a, b) => {
      const multiplier = sortOrder === "asc" ? 1 : -1;
      if (sortBy === "priority") {
        const score = (value: string) => value === "Critical" ? 4 : value === "High" ? 3 : value === "Medium" ? 2 : 1;
        return (score(a.priority) - score(b.priority)) * multiplier;
      }
      if (sortBy === "slaDue") {
        const aDue = new Date(a.resolutionDueAt || a.createdAt).getTime();
        const bDue = new Date(b.resolutionDueAt || b.createdAt).getTime();
        return (aDue - bDue) * multiplier;
      }
      const aTs = new Date((a as any)[sortBy] || a.createdAt).getTime();
      const bTs = new Date((b as any)[sortBy] || b.createdAt).getTime();
      return (aTs - bTs) * multiplier;
    });

    const total = records.length;
    const start = (page - 1) * pageSize;
    const paged = records.slice(start, start + pageSize).map((ticket) => serializeTicket(ticket, directory)).filter(Boolean);
    return c.json({ tickets: paged, total, page, pageSize });
  } catch (err) {
    console.error("Get tickets error:", err);
    return c.json({ error: "Failed to fetch tickets" }, 500);
  }
});

app.post("/server/tickets", async (c) => {
  try {
    const user = await getAuthUser(c);
    if (!user?.id) return c.json({ error: "Unauthorized" }, 401);
    const role = getRoleFromUser(user);
    const parsed = TicketCreatePayloadSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json({ error: parsed.error.flatten() }, 400);
    }

    const settings = await readTicketSettings();
    const now = new Date().toISOString();
    const id = crypto.randomUUID();
    const ymd = now.slice(0, 10).replace(/-/g, "");
    const ticketNumber = `TKT-${ymd}-${id.slice(0, 6).toUpperCase()}`;
    const assignedGroup = normalizeTeamName(parsed.data.assignedGroup) || normalizeTeamName(getUserTeams(user)[0] || "");
    const attachments = parsed.data.attachments
      .map((entry) => normalizeTicketAttachment(entry, user.id))
      .filter((entry: any) => Boolean(entry));
    const assignedAgentId = parsed.data.assignedAgentId || "";
    const startStatus = assignedAgentId || assignedGroup ? "Assigned" : "Open";
    const initialSla = createSlaObject(parsed.data.priority, now, settings);
    const ticket = normalizeTicketRecord({
      id,
      ticketNumber,
      title: parsed.data.title,
      description: parsed.data.description,
      address: parsed.data.address,
      soNumber: parsed.data.soNumber,
      category: parsed.data.category,
      subcategory: parsed.data.subcategory,
      priority: parsed.data.priority,
      impact: parsed.data.impact,
      urgency: parsed.data.urgency,
      status: startStatus,
      requesterId: user.id,
      assignedAgentId,
      assignedGroup,
      source: parsed.data.source || "Portal",
      attachments,
      dueDate: parsed.data.dueDate || "",
      firstResponseDueAt: initialSla.firstResponseDueAt,
      resolutionDueAt: initialSla.resolutionDueAt,
      createdAt: now,
      updatedAt: now,
      resolvedAt: "",
      closedAt: "",
      sla: initialSla,
    });

    if (!ticket) return c.json({ error: "Invalid ticket payload" }, 400);
    computeTicketSlaFlags(ticket);
    await kv.set(`ticket:${id}`, ticket);
    await createTicketAudit(id, user.id, "ticket_created", null, {
      ticketNumber: ticket.ticketNumber,
      status: ticket.status,
      priority: ticket.priority,
    });
    if (ticket.assignedAgentId) {
      await createTicketNotification(ticket.assignedAgentId, {
        ticketId: id,
        event: "ticket_assigned",
        message: `You were assigned ticket ${ticket.ticketNumber}.`,
        actorId: user.id,
      });
    }
    const directory = await getUserDirectoryFast();
    return c.json({ ticket: serializeTicket(ticket, directory) });
  } catch (err) {
    console.error("Create ticket error:", err);
    return c.json({ error: "Failed to create ticket" }, 500);
  }
});

app.get("/server/tickets/:id", async (c) => {
  try {
    const user = await getAuthUser(c);
    if (!user?.id) return c.json({ error: "Unauthorized" }, 401);
    const role = getRoleFromUser(user);
    const id = c.req.param("id");
    if (id === "dashboard") {
      const stats = await buildTicketDashboardStats(user, role);
      return c.json({ stats });
    }
    const ticket = (await readTickets()).find((entry) => entry.id === id);
    if (!ticket) return c.json({ error: "Ticket not found" }, 404);
    if (!canViewTicket(ticket, user, role)) return c.json({ error: "Forbidden" }, 403);

    computeTicketSlaFlags(ticket);
    const [commentsRaw, auditsRaw, directory] = await Promise.all([
      readTicketComments(id),
      readTicketAudits(id),
      getUserDirectoryFast(),
    ]);
    const comments = commentsRaw
      .filter((entry) => entry.visibility === "public" || canManageTicket(ticket, user, role) || role === "admin" || role === "team_lead")
      .map((entry) => ({
        ...entry,
        authorName: resolveUserName(entry.authorId, directory, entry.authorId),
      }));
    const audits = auditsRaw.map((entry) => ({
      ...entry,
      actorName: resolveUserName(entry.actorId, directory, entry.actorId),
    }));
    const serialized = serializeTicket(ticket, directory);
    return c.json({
      ticket: {
        ...serialized,
        comments,
        audits,
      },
    });
  } catch (err) {
    console.error("Get ticket detail error:", err);
    return c.json({ error: "Failed to fetch ticket" }, 500);
  }
});

app.put("/server/tickets/:id", async (c) => {
  try {
    const user = await getAuthUser(c);
    if (!user?.id) return c.json({ error: "Unauthorized" }, 401);
    const role = getRoleFromUser(user);
    const id = c.req.param("id");
    const parsed = TicketUpdatePayloadSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json({ error: parsed.error.flatten() }, 400);
    }

    const current = (await readTickets()).find((entry) => entry.id === id);
    if (!current) return c.json({ error: "Ticket not found" }, 404);
    const canManage = canManageTicket(current, user, role);
    if (!canManage && current.requesterId !== user.id) {
      return c.json({ error: "Forbidden" }, 403);
    }
    if (current.status === "Closed" && role !== "admin") {
      return c.json({ error: "Closed tickets are read-only" }, 403);
    }

    const updates = parsed.data;
    if (!canManage && role === "user") {
      const updateKeys = Object.keys(updates);
      const requesterAllowed = updateKeys.length > 0 &&
        updateKeys.every((key) => key === "status") &&
        updates.status === "Closed";
      if (!requesterAllowed) {
        return c.json({ error: "Requester cannot edit internal ticket fields" }, 403);
      }
    }
    const next = { ...current, ...updates };
    const oldAttachmentsJson = JSON.stringify(current.attachments || []);
    next.title = updates.title !== undefined ? sanitizeText(updates.title, 200) : current.title;
    next.description = updates.description !== undefined ? sanitizeText(updates.description, 10000) : current.description;
    next.address = updates.address !== undefined ? sanitizeText(updates.address, 300) : current.address;
    next.soNumber = updates.soNumber !== undefined ? sanitizeText(updates.soNumber, 80) : current.soNumber;
    next.category = updates.category !== undefined ? sanitizeText(updates.category, 100) : current.category;
    next.subcategory = updates.subcategory !== undefined ? sanitizeText(updates.subcategory, 120) : current.subcategory;
    next.assignedGroup = updates.assignedGroup !== undefined ? normalizeTeamName(updates.assignedGroup) : current.assignedGroup;
    if (updates.attachments) {
      next.attachments = updates.attachments
        .map((entry) => normalizeTicketAttachment(entry, user.id))
        .filter((entry: any) => Boolean(entry));
    }

    if (updates.priority && updates.priority !== current.priority) {
      const settings = await readTicketSettings();
      const createdAt = current.createdAt || new Date().toISOString();
      const existingFirstResponseAt = current.sla?.firstResponseAt || "";
      const existingResolutionAt = current.sla?.resolutionAt || "";
      const recreatedSla = createSlaObject(updates.priority, createdAt, settings);
      next.sla = {
        ...recreatedSla,
        firstResponseAt: existingFirstResponseAt,
        resolutionAt: existingResolutionAt,
        pausedAt: current.sla?.pausedAt || "",
      };
    }

    if (updates.status && updates.status !== current.status) {
      const isRequester = current.requesterId === user.id;
      if (updates.status === "Closed" && !canCloseTicket(current, user, role)) {
        return c.json({ error: "Forbidden" }, 403);
      }
      if (!ensureTicketTransition(current.status, updates.status, role === "admin")) {
        return c.json({ error: "Invalid status transition" }, 400);
      }
      if (isRequester && updates.status !== "Closed" && role === "user") {
        return c.json({ error: "Requester can only close tickets" }, 403);
      }
      applySlaPauseResume(next, updates.status);
      if (updates.status === "Resolved" && !next.resolvedAt) {
        next.resolvedAt = new Date().toISOString();
        if (!next.sla?.resolutionAt) {
          next.sla.resolutionAt = next.resolvedAt;
        }
      }
      if (updates.status === "Closed" && !next.closedAt) {
        next.closedAt = new Date().toISOString();
      }
      if ((updates.status === "Assigned" || updates.status === "In Progress") && next.closedAt) {
        next.closedAt = "";
      }
    }

    next.updatedAt = new Date().toISOString();
    computeTicketSlaFlags(next);
    const normalized = normalizeTicketRecord(next);
    if (!normalized) return c.json({ error: "Invalid ticket update" }, 400);
    await kv.set(`ticket:${id}`, normalized);

    const trackedFields: Array<keyof typeof normalized> = ["status", "priority", "assignedAgentId", "assignedGroup", "impact", "urgency", "category", "subcategory", "address", "soNumber"];
    for (const field of trackedFields) {
      if ((current as any)[field] !== (normalized as any)[field]) {
        await createTicketAudit(id, user.id, `ticket_${String(field)}_changed`, (current as any)[field], (normalized as any)[field]);
      }
    }
    if (JSON.stringify(normalized.attachments || []) !== oldAttachmentsJson) {
      await createTicketAudit(id, user.id, "ticket_attachments_changed", current.attachments || [], normalized.attachments || []);
    }
    if (normalized.sla.firstResponseStatus === "Breached" && current.sla.firstResponseStatus !== "Breached") {
      await createTicketAudit(id, user.id, "sla_first_response_breached", current.sla.firstResponseStatus, normalized.sla.firstResponseStatus);
      await createTicketNotification(normalized.assignedAgentId || normalized.requesterId, {
        ticketId: id,
        event: "sla_first_response_breached",
        message: `First response SLA breached for ${normalized.ticketNumber}.`,
        actorId: user.id,
      });
    }
    if (normalized.sla.resolutionStatus === "Breached" && current.sla.resolutionStatus !== "Breached") {
      await createTicketAudit(id, user.id, "sla_resolution_breached", current.sla.resolutionStatus, normalized.sla.resolutionStatus);
      await createTicketNotification(normalized.assignedAgentId || normalized.requesterId, {
        ticketId: id,
        event: "sla_resolution_breached",
        message: `Resolution SLA breached for ${normalized.ticketNumber}.`,
        actorId: user.id,
      });
    }
    if (current.status !== normalized.status) {
      await createTicketNotification(normalized.requesterId, {
        ticketId: id,
        event: "ticket_status_changed",
        message: `${normalized.ticketNumber} status changed to ${normalized.status}.`,
        actorId: user.id,
      });
    }
    if (current.assignedAgentId !== normalized.assignedAgentId && normalized.assignedAgentId) {
      await createTicketNotification(normalized.assignedAgentId, {
        ticketId: id,
        event: "ticket_assigned",
        message: `You were assigned ticket ${normalized.ticketNumber}.`,
        actorId: user.id,
      });
    }
    if (!current.resolvedAt && normalized.resolvedAt) {
      await createTicketNotification(normalized.requesterId, {
        ticketId: id,
        event: "ticket_resolved",
        message: `${normalized.ticketNumber} was resolved.`,
        actorId: user.id,
      });
    }

    const directory = await getUserDirectoryFast();
    return c.json({ ticket: serializeTicket(normalized, directory) });
  } catch (err) {
    console.error("Update ticket error:", err);
    return c.json({ error: "Failed to update ticket" }, 500);
  }
});

app.post("/server/tickets/:id/comments", async (c) => {
  try {
    const user = await getAuthUser(c);
    if (!user?.id) return c.json({ error: "Unauthorized" }, 401);
    const role = getRoleFromUser(user);
    const id = c.req.param("id");
    const parsed = TicketCommentPayloadSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json({ error: parsed.error.flatten() }, 400);
    }

    const ticket = (await readTickets()).find((entry) => entry.id === id);
    if (!ticket) return c.json({ error: "Ticket not found" }, 404);
    if (!canViewTicket(ticket, user, role)) return c.json({ error: "Forbidden" }, 403);
    if (ticket.status === "Closed" && role !== "admin") return c.json({ error: "Closed tickets are read-only" }, 403);
    if (parsed.data.visibility === "internal" && !canManageTicket(ticket, user, role) && role !== "admin" && role !== "team_lead") {
      return c.json({ error: "Forbidden" }, 403);
    }

    const createdAt = new Date().toISOString();
    const commentId = crypto.randomUUID();
    const comment = normalizeTicketCommentRecord({
      id: commentId,
      ticketId: id,
      authorId: user.id,
      visibility: parsed.data.visibility,
      message: parsed.data.message,
      attachments: parsed.data.attachments,
      createdAt,
    });
    if (!comment) return c.json({ error: "Invalid comment payload" }, 400);

    await kv.set(`ticket-comment:${id}:${createdAt}:${commentId}`, comment);
    await createTicketAudit(id, user.id, "ticket_comment_added", null, {
      visibility: comment.visibility,
      messageLength: comment.message.length,
    });
    if (comment.visibility === "public" && ticket.requesterId && ticket.requesterId !== user.id) {
      await createTicketNotification(ticket.requesterId, {
        ticketId: id,
        event: "ticket_public_reply",
        message: `New reply on ${ticket.ticketNumber}.`,
        actorId: user.id,
      });
    }

    const current = { ...ticket };
    if (
      comment.visibility === "public" &&
      !current.sla.firstResponseAt &&
      isTicketAgentUser(user, role, current)
    ) {
      current.sla.firstResponseAt = createdAt;
      current.updatedAt = createdAt;
      computeTicketSlaFlags(current);
      await kv.set(`ticket:${id}`, current);
      await createTicketAudit(id, user.id, "ticket_first_response_marked", null, createdAt);
    }

    const directory = await getUserDirectoryFast();
    const serializedTicket = serializeTicket(current, directory);
    return c.json({
      comment: {
        ...comment,
        authorName: resolveUserName(comment.authorId, directory, comment.authorId),
      },
      ticket: serializedTicket,
    });
  } catch (err) {
    console.error("Add ticket comment error:", err);
    return c.json({ error: "Failed to add ticket comment" }, 500);
  }
});

app.get("/server/tickets/dashboard", async (c) => {
  try {
    const user = await getAuthUser(c);
    if (!user?.id) return c.json({ error: "Unauthorized" }, 401);
    const role = getRoleFromUser(user);
    const stats = await buildTicketDashboardStats(user, role);
    return c.json({ stats });
  } catch (err) {
    console.error("Ticket dashboard error:", err);
    return c.json({ error: "Failed to fetch ticket dashboard" }, 500);
  }
});

// ==================== QUOTA ROUTES ====================

app.get("/server/quota-target", async (c) => {
  try {
    const user = await getAuthUser(c);
    if (!user?.id) return c.json({ error: "Unauthorized" }, 401);

    const target = await readUserQuotaTargetRecord(user.id);
    return c.json(target);
  } catch (err) {
    console.error("Get quota target error:", err);
    return c.json({ error: "Failed to fetch quota target" }, 500);
  }
});

app.get("/server/quota-targets", async (c) => {
  try {
    const user = await getAuthUser(c);
    if (!user?.id) return c.json({ error: "Unauthorized" }, 401);
    const role = getRoleFromUser(user);
    if (!canManageUsers(role)) return c.json({ error: "Forbidden" }, 403);

    const usersResult = await supabase.auth.admin.listUsers({ page: 1, perPage: 1000 });
    if (usersResult.error) {
      return c.json({ error: usersResult.error.message }, 500);
    }

    const activeUsers = (usersResult.data.users || []).filter((entry) => isUserActive(entry));
    const userMap = new Map(
      activeUsers.map((entry) => [
        entry.id,
        {
          userId: entry.id,
          email: entry.email || "",
          name: entry.user_metadata?.name || entry.email || "User",
          role: serializeRole(entry.user_metadata?.role),
          teams: getUserTeams(entry),
        },
      ]),
    );

    const targets = await listQuotaTargets();
    const targetByUser = new Map(targets.map((target) => [target.userId, target]));
    const merged = activeUsers.map((entry) => {
      const record = targetByUser.get(entry.id);
      const base = userMap.get(entry.id)!;
      return {
        ...base,
        amount: record?.amount || 0,
        updatedAt: record?.updatedAt || "",
      };
    });

    return c.json({ targets: merged });
  } catch (err) {
    console.error("Get quota targets error:", err);
    return c.json({ error: "Failed to fetch quota targets" }, 500);
  }
});

app.get("/server/quota", async (c) => {
  try {
    const user = await getAuthUser(c);
    if (!user?.id) return c.json({ error: "Unauthorized" }, 401);

    const role = getRoleFromUser(user);
    const directory = await getUserDirectoryFast();
    const records = (await readProjects())
      .filter((project) => canViewProject(project, user, role))
      .map((project) => serializeProject(project, directory))
      .sort((a, b) => {
        const aTs = new Date(a.updatedAt || a.createdAt || 0).getTime();
        const bTs = new Date(b.updatedAt || b.createdAt || 0).getTime();
        return bTs - aTs;
      });

    const proposals = records.filter((project) => project.projectType === "proposal");
    const projects = records.filter((project) => project.projectType === "project");

    const proposalAmount = proposals.reduce((sum, project) => sum + getProjectAmount(project), 0);
    const projectAmount = projects.reduce((sum, project) => sum + getProjectAmount(project), 0);
    const grandTotal = proposalAmount + projectAmount;

    const userAttributedRecords = records.filter((project) => {
      const techAssignedIds = Array.isArray(project.techAssignedIds) ? project.techAssignedIds : [];
      return project.createdBy === user.id || project.userId === user.id || techAssignedIds.includes(user.id);
    });
    const userAttributedQuotaRecords = userAttributedRecords.filter(
      (project) => project.projectType === "project" && project.status !== "Cancelled",
    );
    const userAttributedGrandTotal = userAttributedQuotaRecords.reduce((sum, project) => sum + getProjectAmount(project), 0);

    const userQuotaTargetRecord = await readUserQuotaTargetRecord(user.id);
    const userQuotaTarget = userQuotaTargetRecord.amount;
    const userQuotaProgressPercent = userQuotaTarget > 0
      ? Number(Math.min(100, (userAttributedGrandTotal / userQuotaTarget) * 100).toFixed(2))
      : 0;
    const userQuotaProgressPercentRaw = userQuotaTarget > 0
      ? Number(((userAttributedGrandTotal / userQuotaTarget) * 100).toFixed(2))
      : 0;
    const userQuotaRemainingAmount = userQuotaTarget > 0 ? Math.max(0, userQuotaTarget - userAttributedGrandTotal) : 0;
    const userQuotaExceededAmount = userQuotaTarget > 0 ? Math.max(0, userAttributedGrandTotal - userQuotaTarget) : 0;

    const totalProposals = proposals.length;
    const totalProjects = projects.length;
    const activeProjects = projects.filter(
      (project) => project.status !== "Completed" && project.status !== "Cancelled",
    ).length;
    const openProposals = proposals.filter(
      (project) => project.status !== "Completed" && project.status !== "Cancelled",
    ).length;
    const completedProjects = projects.filter((project) => project.status === "Completed").length;

    const convertedProjects = projects.filter(
      (project) => typeof project.sourceProposalId === "string" && project.sourceProposalId.trim().length > 0,
    ).length;
    const conversionRate = totalProposals > 0
      ? Number(((convertedProjects / totalProposals) * 100).toFixed(2))
      : 0;

    const monthlyMap = new Map<string, { month: string; proposalAmount: number; projectAmount: number }>();
    for (const project of records) {
      const month = toMonthKey(project.startDate || project.createdAt || project.updatedAt || "");
      if (!month) continue;

      const amount = getProjectAmount(project);
      const current = monthlyMap.get(month) || { month, proposalAmount: 0, projectAmount: 0 };
      if (project.projectType === "proposal") {
        current.proposalAmount += amount;
      } else {
        current.projectAmount += amount;
      }
      monthlyMap.set(month, current);
    }
    const monthlyTrend = Array.from(monthlyMap.values())
      .sort((a, b) => a.month.localeCompare(b.month))
      .map((entry) => ({
        ...entry,
        totalAmount: entry.proposalAmount + entry.projectAmount,
      }));

    return c.json({
      summary: {
        totalProposals,
        totalProjects,
        proposalAmount,
        projectAmount,
        grandTotal,
        activeProjects,
        openProposals,
        completedProjects,
        total_proposals: totalProposals,
        total_projects: totalProjects,
        proposal_amount: proposalAmount,
        project_amount: projectAmount,
        grand_total: grandTotal,
      },
      quotaMetrics: {
        proposalPipelineAmount: proposalAmount,
        activeDeliveryAmount: projectAmount,
        conversionCount: convertedProjects,
        conversionRate,
        averageProposalValue: totalProposals > 0 ? proposalAmount / totalProposals : 0,
        averageProjectValue: totalProjects > 0 ? projectAmount / totalProjects : 0,
      },
      statusBreakdown: {
        all: buildStatusCounts(records),
        proposals: buildStatusCounts(proposals),
        projects: buildStatusCounts(projects),
      },
      groupedTotals: {
        byClient: buildGroupedTotals(records, (project) => project.client || "Unassigned Client"),
        byAccountManager: buildGroupedTotals(records, (project) => project.accountManager || "Unassigned"),
        byTeam: buildGroupedTotals(records, (project) => project.team || "Unassigned"),
      },
      monthlyTrend,
      userQuotaTarget,
      userQuotaCountableAmount: userAttributedGrandTotal,
      userQuotaProgressPercent,
      userQuotaProgressPercentRaw,
      userQuotaRemainingAmount,
      userQuotaExceededAmount,
      userQuotaTargetUpdatedAt: userQuotaTargetRecord.updatedAt,
      proposals,
      projects,
      records,
    });
  } catch (err) {
    console.error("Get quota data error:", err);
    return c.json({ error: "Failed to fetch quota data" }, 500);
  }
});

app.put("/server/quota-target", async (c) => {
  try {
    const user = await getAuthUser(c);
    if (!user?.id) return c.json({ error: "Unauthorized" }, 401);

    const parsed = QuotaTargetPayloadSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json({ error: parsed.error.flatten() }, 400);
    }

    const amount = Number.isFinite(parsed.data.amount) ? Math.max(0, parsed.data.amount) : 0;
    const updatedAt = new Date().toISOString();
    await kv.set(`quota-target:${user.id}`, {
      userId: user.id,
      amount,
      updatedAt,
    });

    return c.json({ userId: user.id, amount, updatedAt });
  } catch (err) {
    console.error("Update quota target error:", err);
    return c.json({ error: "Failed to update quota target" }, 500);
  }
});

// ==================== DASHBOARD ROUTES ====================

// Get dashboard statistics
app.get("/server/dashboard/stats", async (c) => {
  try {
    const user = await getAuthUser(c);
    if (!user?.id) return c.json({ error: "Unauthorized" }, 401);

    const role = getRoleFromUser(user);
    const directory = await getUserDirectoryFast();
    const projects = (await readProjects()).filter((project) => canViewProject(project, user, role));
    const projectMap = projects.reduce((acc, project) => {
      acc[project.id] = project;
      return acc;
    }, {} as Record<string, any>);

    const tasks = (await readTasks())
      .filter((task) => projectMap[task.projectId])
      .filter((task) => canViewTask(task, projectMap[task.projectId], user, role));

    const serializedTasks = tasks.map((task) => serializeTask(task, projectMap, directory));
    const tasksByStatus = serializedTasks.reduce((acc, task) => {
      acc[task.status] = (acc[task.status] || 0) + 1;
      return acc;
    }, {} as Record<string, number>);
    const tasksByPriority = serializedTasks.reduce((acc, task) => {
      acc[task.priority] = (acc[task.priority] || 0) + 1;
      return acc;
    }, {} as Record<string, number>);
    const projectsByStatus = projects.reduce((acc, project) => {
      acc[project.status] = (acc[project.status] || 0) + 1;
      return acc;
    }, {} as Record<string, number>);

    const baseStats = {
      totalProjects: projects.length,
      totalTasks: serializedTasks.length,
      pendingTasks: serializedTasks.filter((task) => task.status === "Pending" || task.status === "Not Started").length,
      inProgressTasks: serializedTasks.filter((task) => task.status === "In Progress").length,
      completedTasks: serializedTasks.filter((task) => task.status === "Completed").length,
      overdueTasks: serializedTasks.filter((task) => task.isOverdue).length,
      tasksByStatus,
      tasksByPriority,
      projectsByStatus,
    };

    if (role === "admin") {
      const usersResult = await supabase.auth.admin.listUsers({ page: 1, perPage: 1000 });
      const totalUsers = usersResult.error
        ? 0
        : (usersResult.data.users || []).filter((authUser) => authUser.user_metadata?.isActive !== false).length;

      const projectsByAccountManager = projects.reduce((acc, project) => {
        const name = (project.accountManager || "").trim() || "Unassigned";
        acc[name] = (acc[name] || 0) + 1;
        return acc;
      }, {} as Record<string, number>);

      return c.json({
        stats: {
          ...baseStats,
          totalUsers,
          projectsByAccountManager,
        },
      });
    }

    const assignedProjects = projects.filter((project) =>
      project.createdBy === user.id || (project.techAssignedIds || []).includes(user.id)
    ).length;
    const assignedTasks = serializedTasks.filter((task) => task.assignedTo === user.id).length;
    const inProgressAssignedTasks = serializedTasks.filter(
      (task) => task.assignedTo === user.id && task.status === "In Progress",
    ).length;

    return c.json({
      stats: {
        ...baseStats,
        assignedProjects,
        assignedTasks,
        inProgressAssignedTasks,
      },
    });
  } catch (err) {
    console.error("Get dashboard stats error:", err);
    return c.json({ error: 'Failed to fetch dashboard stats' }, 500);
  }
});

Deno.serve(app.fetch);


