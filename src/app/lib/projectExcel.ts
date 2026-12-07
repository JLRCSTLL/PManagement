import type { Project, ProjectFormData } from '../types';

export interface ProjectImportRow {
  rowNumber: number;
  project: ProjectFormData;
  issue?: string;
  duplicate: boolean;
  imported?: boolean;
  serverError?: string;
}

export interface ProjectImportPreview {
  sheetName: string;
  headerRowNumber: number;
  skippedRows: number;
  rows: ProjectImportRow[];
}

type ImportColumn =
  | 'accountManager'
  | 'date'
  | 'purchaseOrderNo'
  | 'salesType'
  | 'team'
  | 'projectMonth'
  | 'client'
  | 'projectName'
  | 'amount'
  | 'status'
  | 'projectType'
  | 'targetEndDate'
  | 'priority'
  | 'riskLevel'
  | 'progress'
  | 'description'
  | 'driveLink';

const HEADER_ALIASES: Record<ImportColumn, string[]> = {
  accountManager: ['ae', 'account executive', 'account manager', 'sales executive'],
  date: ['date', 'project date', 'start date'],
  purchaseOrderNo: ['p.o. no.', 'po no', 'po number', 'purchase order no', 'purchase order number'],
  salesType: ['sales type', 'sales category'],
  team: ['team / department', 'team department', 'visibility team'],
  projectMonth: ['month', 'report month'],
  client: ['account name', 'client', 'customer'],
  projectName: ['type / scope of work', 'scope of work', 'project scope', 'project name'],
  amount: ['amount (php)', 'amount', 'project amount', 'value'],
  status: ['status', 'project status'],
  projectType: ['project type'],
  targetEndDate: ['target end date', 'end date'],
  priority: ['priority'],
  riskLevel: ['risk level'],
  progress: ['progress (%)', 'progress'],
  description: ['description'],
  driveLink: ['drive link', 'project drive link'],
};

const REQUIRED_COLUMNS: ImportColumn[] = [
  'accountManager',
  'date',
  'purchaseOrderNo',
  'salesType',
  'client',
  'projectName',
  'amount',
  'status',
];

const COLUMN_LABELS: Record<ImportColumn, string> = {
  accountManager: 'AE',
  date: 'Date',
  purchaseOrderNo: 'P.O. No.',
  salesType: 'Sales Type',
  team: 'Team / Department',
  projectMonth: 'Month',
  client: 'Account Name',
  projectName: 'Type / Scope of Work',
  amount: 'Amount (PHP)',
  status: 'Status',
  projectType: 'Project Type',
  targetEndDate: 'Target End Date',
  priority: 'Priority',
  riskLevel: 'Risk Level',
  progress: 'Progress (%)',
  description: 'Description',
  driveLink: 'Drive Link',
};

const MONTH_NAMES = ['JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE', 'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER'];

function normalizeHeader(value: unknown): string {
  return String(value ?? '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function formatLocalDate(date: Date): string {
  const year = String(date.getFullYear()).padStart(4, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return year + '-' + month + '-' + day;
}

function readText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return formatLocalDate(value);
  }
  return String(value).trim();
}

function isPlaceholder(value: string): boolean {
  return !value || /^[-–—]+$/.test(value.trim());
}

function getCell(row: unknown[], column: ImportColumn, columns: Partial<Record<ImportColumn, number>>): unknown {
  const index = columns[column];
  return index === undefined ? '' : row[index];
}

function findHeader(row: unknown[]): Partial<Record<ImportColumn, number>> {
  const normalized = row.map(normalizeHeader);
  const columns: Partial<Record<ImportColumn, number>> = {};

  for (const [column, aliases] of Object.entries(HEADER_ALIASES) as [ImportColumn, string[]][]) {
    const normalizedAliases = aliases.map(normalizeHeader);
    const index = normalized.findIndex((value) => normalizedAliases.includes(value));
    if (index >= 0) columns[column] = index;
  }

  return columns;
}

function parseAmount(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? value : null;
  const text = readText(value);
  if (isPlaceholder(text)) return null;
  const parsed = Number(text.replace(/php/gi, '').replace(/[^\d.-]/g, ''));
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function parseDate(value: unknown, date1904: boolean): { value: string; invalid: boolean } {
  if (value === null || value === undefined || isPlaceholder(readText(value))) {
    return { value: '', invalid: false };
  }

  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return { value: '', invalid: true };
    return { value: formatLocalDate(value), invalid: false };
  }

  if (typeof value === 'number' && Number.isFinite(value)) {
    const epoch = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
    const date = new Date(epoch + Math.floor(value) * 24 * 60 * 60 * 1000);
    return Number.isNaN(date.getTime())
      ? { value: '', invalid: true }
      : { value: date.toISOString().slice(0, 10), invalid: false };
  }

  let date: Date | null = null;
  const text = readText(value);
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text);
  if (iso) {
    const year = Number(iso[1]);
    const month = Number(iso[2]);
    const day = Number(iso[3]);
    const candidate = new Date(Date.UTC(year, month - 1, day));
    if (candidate.getUTCFullYear() === year && candidate.getUTCMonth() === month - 1 && candidate.getUTCDate() === day) {
      return { value: String(year).padStart(4, '0') + '-' + String(month).padStart(2, '0') + '-' + String(day).padStart(2, '0'), invalid: false };
    }
  } else {
    const candidate = new Date(text);
    if (!Number.isNaN(candidate.getTime())) date = candidate;
  }

  if (!date || Number.isNaN(date.getTime())) return { value: '', invalid: true };
  return { value: formatLocalDate(date), invalid: false };
}

function parseStatus(value: string): Project['status'] | null {
  const normalized = value.trim().toLowerCase().replace(/[_-]+/g, ' ');
  if (!normalized) return 'Not Started';
  if (normalized === 'completed' || normalized === 'complete') return 'Completed';
  if (normalized === 'ongoing' || normalized === 'in progress' || normalized === 'inprogress') return 'In Progress';
  if (normalized === 'on hold' || normalized === 'hold') return 'On Hold';
  if (normalized === 'cancelled' || normalized === 'canceled') return 'Cancelled';
  if (normalized === 'not started') return 'Not Started';
  return null;
}

function parsePriority(value: string): Project['priority'] | null {
  const normalized = value.trim().toLowerCase();
  if (!normalized) return 'Medium';
  if (normalized === 'low') return 'Low';
  if (normalized === 'medium') return 'Medium';
  if (normalized === 'high') return 'High';
  if (normalized === 'critical') return 'Critical';
  return null;
}

function parseRiskLevel(value: string): Project['riskLevel'] | null {
  const normalized = value.trim().toLowerCase();
  if (!normalized) return 'Low';
  if (normalized === 'low') return 'Low';
  if (normalized === 'medium') return 'Medium';
  if (normalized === 'high') return 'High';
  return null;
}

function importKey(project: Pick<ProjectFormData, 'client' | 'projectName' | 'startDate' | 'amount' | 'purchaseOrderNo' | 'salesType' | 'projectMonth'>): string {
  return [
    project.client.trim().toLowerCase().replace(/\s+/g, ' '),
    project.projectName.trim().toLowerCase().replace(/\s+/g, ' '),
    project.startDate || '',
    project.amount.toFixed(2),
    project.purchaseOrderNo.trim().toLowerCase().replace(/\s+/g, ' '),
    project.salesType.trim().toLowerCase().replace(/\s+/g, ' '),
    project.projectMonth.trim().toLowerCase().replace(/\s+/g, ' '),
  ].join('|');
}

export async function parseProjectWorkbook(
  data: ArrayBuffer,
  existingProjects: Project[],
  defaultTeam = '',
): Promise<ProjectImportPreview> {
  const XLSX = await import('./sheetjs');
  const workbook = XLSX.read(data, { type: 'array', cellDates: true });
  const sheetName = workbook.SheetNames[0];
  const sheet = sheetName ? workbook.Sheets[sheetName] : undefined;
  if (!sheet) throw new Error('The Excel file does not contain a worksheet.');

  const grid = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: '', blankrows: true }) as unknown[][];
  const headerIndex = grid.slice(0, 20).findIndex((row) => {
    const columns = findHeader(row);
    return REQUIRED_COLUMNS.every((column) => columns[column] !== undefined);
  });
  if (headerIndex < 0) {
    throw new Error('Required columns: ' + REQUIRED_COLUMNS.map((column) => COLUMN_LABELS[column]).join(', ') + '.');
  }

  const columns = findHeader(grid[headerIndex] || []);
  const seenKeys = new Set(existingProjects.map((project) => importKey(project)));
  const rows: ProjectImportRow[] = [];
  let skippedRows = 0;
  const date1904 = workbook.Workbook?.WBProps?.date1904 === true;

  for (let index = headerIndex + 1; index < grid.length; index += 1) {
    const row = grid[index] || [];
    const projectName = readText(getCell(row, 'projectName', columns));
    const client = readText(getCell(row, 'client', columns));
    const accountManager = readText(getCell(row, 'accountManager', columns));
    const purchaseOrderNo = readText(getCell(row, 'purchaseOrderNo', columns));
    const salesType = readText(getCell(row, 'salesType', columns));
    const workbookTeam = readText(getCell(row, 'team', columns));
    const monthText = readText(getCell(row, 'projectMonth', columns));
    const statusText = readText(getCell(row, 'status', columns));

    const hasIdentifier = [projectName, client, accountManager, purchaseOrderNo].some((value) => !isPlaceholder(value));
    if (!hasIdentifier) {
      skippedRows += 1;
      continue;
    }
    if (!client && !accountManager && !purchaseOrderNo && /\btotal\s*:?\s*$/i.test(projectName)) {
      skippedRows += 1;
      continue;
    }

    const issues: string[] = [];
    if (isPlaceholder(projectName)) issues.push('Project scope is required.');
    if (isPlaceholder(client)) issues.push('Account name is required.');
    if (isPlaceholder(accountManager)) issues.push('AE is required.');

    const parsedStartDate = parseDate(getCell(row, 'date', columns), date1904);
    if (parsedStartDate.invalid) issues.push('Date is invalid.');

    const parsedEndDate = parseDate(getCell(row, 'targetEndDate', columns), date1904);
    if (parsedEndDate.invalid) issues.push('Target end date is invalid.');

    const amount = parseAmount(getCell(row, 'amount', columns));
    if (amount === null) issues.push('Amount must be a non-negative number.');

    const status = parseStatus(statusText);
    if (!status) issues.push('Status must be Completed, Ongoing, In Progress, On Hold, Not Started, or Cancelled.');

    const projectTypeText = readText(getCell(row, 'projectType', columns)).toLowerCase();
    const projectType = projectTypeText ? projectTypeText === 'proposal' ? 'proposal' : projectTypeText === 'project' ? 'project' : null : 'project';
    if (!projectType) issues.push('Project Type must be Project or Proposal.');

    const priorityText = readText(getCell(row, 'priority', columns));
    const priority = parsePriority(priorityText);
    if (!priority) issues.push('Priority must be Low, Medium, High, or Critical.');

    const riskText = readText(getCell(row, 'riskLevel', columns));
    const riskLevel = parseRiskLevel(riskText);
    if (!riskLevel) issues.push('Risk Level must be Low, Medium, or High.');

    const progressText = readText(getCell(row, 'progress', columns)).replace(/%$/, '').trim();
    const progressValue = progressText ? Number(progressText) : status === 'Completed' ? 100 : 0;
    const progressInRange = Number.isFinite(progressValue) && progressValue >= 0 && progressValue <= 100;
    const progress = progressInRange ? Math.round(progressValue) : 0;
    if (progressText && !progressInRange) issues.push('Progress must be from 0 to 100.');

    const project: ProjectFormData = {
      projectName: isPlaceholder(projectName) ? '' : projectName,
      client: isPlaceholder(client) ? '' : client,
      projectType: projectType || 'project',
      description: readText(getCell(row, 'description', columns)),
      driveLink: readText(getCell(row, 'driveLink', columns)),
      purchaseOrderNo: isPlaceholder(purchaseOrderNo) ? '' : purchaseOrderNo,
      salesType: isPlaceholder(salesType) ? '' : salesType,
      projectMonth: isPlaceholder(monthText) ? deriveProjectMonth(parsedStartDate.value) : monthText,
      accountManager: isPlaceholder(accountManager) ? '' : accountManager,
      techAssignedIds: [],
      visibleTeams: isPlaceholder(workbookTeam) ? (defaultTeam ? [defaultTeam] : []) : [workbookTeam],
      team: isPlaceholder(workbookTeam) ? defaultTeam : workbookTeam,
      amount: amount ?? 0,
      startDate: parsedStartDate.value,
      targetEndDate: parsedEndDate.value,
      priority: priority || 'Medium',
      status: status || 'Not Started',
      riskLevel: riskLevel || 'Low',
      progress,
      referenceLinks: [],
    };

    const issue = issues.length ? issues.join(' ') : undefined;
    const key = importKey(project);
    const duplicate = !issue && seenKeys.has(key);
    if (!issue) seenKeys.add(key);

    rows.push({
      rowNumber: index + 1,
      project,
      issue,
      duplicate,
    });
  }

  return {
    sheetName,
    headerRowNumber: headerIndex + 1,
    skippedRows,
    rows,
  };
}

function toExcelDate(value: string): Date | '' {
  if (!value) return '';
  const parts = value.slice(0, 10).split('-').map(Number);
  if (parts.length !== 3 || parts.some((part) => !Number.isFinite(part))) return '';
  return new Date(parts[0], parts[1] - 1, parts[2]);
}

function deriveProjectMonth(value: string): string {
  if (!value) return '';
  const month = Number(value.slice(5, 7));
  return month >= 1 && month <= 12 ? MONTH_NAMES[month - 1] : '';
}

export async function exportProjectsToExcel(projects: Project[]): Promise<void> {
  const XLSX = await import('./sheetjs');
  const headers = [
    'MONTH',
    'AE',
    'Date',
    'P.O. No.',
    'SALES TYPE',
    'Team / Department',
    'ACCOUNT NAME',
    'TYPE / SCOPE OF WORK',
    'AMOUNT (PHP)',
    'Status',
    'Project Type',
    'Target End Date',
    'Priority',
    'Risk Level',
    'Progress (%)',
    'Description',
    'Drive Link',
  ];
  const rows = projects.map((project) => {
    const date = toExcelDate(project.startDate);
    const monthIndex = date ? date.getMonth() : -1;
    return [
      project.projectMonth || (monthIndex >= 0 ? MONTH_NAMES[monthIndex] : ''),
      project.accountManager || '',
      date,
      project.purchaseOrderNo || '',
      project.salesType || '',
      project.team || '',
      project.client || '',
      project.projectName || '',
      project.amount || 0,
      project.status || '',
      project.projectType || 'project',
      toExcelDate(project.targetEndDate),
      project.priority || 'Medium',
      project.riskLevel || 'Low',
      project.progress || 0,
      project.description || '',
      project.driveLink || '',
    ];
  });

  const worksheet = XLSX.utils.aoa_to_sheet([headers, ...rows]);
  worksheet['!cols'] = [
    { wch: 14 }, { wch: 24 }, { wch: 14 }, { wch: 24 }, { wch: 18 }, { wch: 22 },
    { wch: 38 }, { wch: 60 }, { wch: 18 }, { wch: 16 }, { wch: 16 }, { wch: 18 },
    { wch: 14 }, { wch: 14 }, { wch: 14 }, { wch: 48 }, { wch: 40 },
  ];

  for (let rowIndex = 1; rowIndex <= rows.length; rowIndex += 1) {
    for (const columnIndex of [2, 11]) {
      const cell = worksheet[XLSX.utils.encode_cell({ r: rowIndex, c: columnIndex })];
      if (cell && cell.t === 'd') cell.z = 'yyyy-mm-dd';
    }
    const amountCell = worksheet[XLSX.utils.encode_cell({ r: rowIndex, c: 8 })];
    if (amountCell) amountCell.z = '"₱"#,##0.00';
  }

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'Projects');
  XLSX.writeFileXLSX(workbook, 'projects-' + new Date().toISOString().slice(0, 10) + '.xlsx');
}
