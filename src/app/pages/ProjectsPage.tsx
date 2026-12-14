import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { Download, FileSpreadsheet, Plus, Search, Upload } from 'lucide-react';
import { toast } from 'sonner';
import { useAuth } from '../contexts/AuthContext';
import { apiClient } from '../lib/api';
import { canCreateProject, canDeleteProject, canEditProject, canManageTeamSettings } from '../lib/permissions';
import { ClientProjectGroup, ClientProjectGroupMeta, Project, ProjectFormData, User } from '../types';
import type { ProjectImportPreview } from '../lib/projectExcel';
import { ProjectForm } from '../components/ProjectForm';
import { ProjectsTable } from '../components/ProjectsTable';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Textarea } from '../components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../components/ui/select';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '../components/ui/dialog';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '../components/ui/alert-dialog';

const DEFAULT_TEAMS = ['AV', 'Project Manager'];

const amountFormatter = new Intl.NumberFormat('en-PH', {
  style: 'currency',
  currency: 'PHP',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

function normalizeUnique(values: string[]): string[] {
  return Array.from(new Set(values.map((value) => value.trim()).filter(Boolean)));
}

const priorityOrder: Record<Project['priority'], number> = {
  Low: 1,
  Medium: 2,
  High: 3,
  Critical: 4,
};

function getHighestPriority(values: Project['priority'][]): Project['priority'] {
  let highest: Project['priority'] = 'Low';
  for (const value of values) {
    if (priorityOrder[value] > priorityOrder[highest]) {
      highest = value;
    }
  }
  return highest;
}

function getClientName(project: Project): string {
  const client = (project.client || '').trim();
  return client || 'Unassigned Client';
}

function buildClientGroups(projects: Project[]): ClientProjectGroup[] {
  const groupMap = new Map<string, Project[]>();
  for (const project of projects) {
    const client = getClientName(project);
    const list = groupMap.get(client) || [];
    list.push(project);
    groupMap.set(client, list);
  }

  return Array.from(groupMap.entries())
    .map(([client, groupedProjects]) => {
      const totalProjects = groupedProjects.length;
      const totalAmount = groupedProjects.reduce((sum, project) => sum + (project.amount || 0), 0);
      const priorities = groupedProjects.map((project) => project.priority);
      const totalProgress = groupedProjects.reduce((sum, project) => sum + (project.progress || 0), 0);
      return {
        client,
        totalProjects,
        totalAmount,
        highestPriority: getHighestPriority(priorities),
        overallProgress: totalProjects > 0 ? Math.round(totalProgress / totalProjects) : 0,
        projects: groupedProjects,
      };
    })
    .sort((a, b) => a.client.localeCompare(b.client));
}

function unwrapValue(input: any): any {
  let current = input;
  let depth = 0;
  while (current && typeof current === 'object' && 'value' in current && depth < 5) {
    current = current.value;
    depth += 1;
  }
  return current;
}

function normalizeProject(raw: any): Project | null {
  const source = unwrapValue(raw);
  if (!source || typeof source !== 'object') return null;
  const projectName = typeof source.projectName === 'string'
    ? source.projectName
    : typeof source.project_name === 'string'
    ? source.project_name
    : '';
  if (typeof source.id !== 'string' || !projectName) {
    return null;
  }
  const rawProjectType = typeof source.projectType === 'string'
    ? source.projectType.trim().toLowerCase()
    : typeof source.project_type === 'string'
    ? source.project_type.trim().toLowerCase()
    : '';
  const projectType: Project['projectType'] = rawProjectType === 'proposal' ? 'proposal' : 'project';

  const links = Array.isArray(source.referenceLinks)
    ? source.referenceLinks
    : Array.isArray(source.reference_links)
    ? source.reference_links
    : source.referenceLink
    ? [{ id: crypto.randomUUID(), label: 'Reference', url: source.referenceLink, note: '', sortOrder: 0 }]
    : [];
  const notes = Array.isArray(source.notes)
    ? source.notes
        .map((entry: any) => ({
          id: typeof entry?.id === 'string' ? entry.id : crypto.randomUUID(),
          body: typeof entry?.body === 'string' ? entry.body : '',
          createdBy: typeof entry?.createdBy === 'string' ? entry.createdBy : '',
          createdByName: typeof entry?.createdByName === 'string' ? entry.createdByName : '',
          createdAt: typeof entry?.createdAt === 'string' ? entry.createdAt : new Date().toISOString(),
        }))
        .filter((entry: any) => entry.body.trim().length > 0)
    : [];

  return {
    id: source.id,
    projectName,
    client: source.client || source.projectId || '',
    projectType,
    proposalStage: source.proposalStage || source.proposal_stage || 'Draft',
    description: source.description || '',
    driveLink: typeof source.driveLink === 'string'
      ? source.driveLink
      : typeof source.drive_link === 'string'
      ? source.drive_link
      : '',
    purchaseOrderNo: typeof source.purchaseOrderNo === 'string'
      ? source.purchaseOrderNo
      : typeof source.purchase_order_no === 'string'
      ? source.purchase_order_no
      : '',
    salesType: typeof source.salesType === 'string'
      ? source.salesType
      : typeof source.sales_type === 'string'
      ? source.sales_type
      : '',
    projectMonth: typeof source.projectMonth === 'string'
      ? source.projectMonth
      : typeof source.project_month === 'string'
      ? source.project_month
      : '',
    accountManager: source.accountManager || source.account_manager || source.accountManagerName || source.owner || '',
    techAssignedIds: Array.isArray(source.techAssignedIds) ? source.techAssignedIds : [],
    techAssignedNames: Array.isArray(source.techAssignedNames) ? source.techAssignedNames : [],
    visibleTeams: Array.isArray(source.visibleTeams)
      ? source.visibleTeams
      : Array.isArray(source.visible_teams)
      ? source.visible_teams
      : [],
    visibleTeamNames: Array.isArray(source.visibleTeamNames)
      ? source.visibleTeamNames
      : Array.isArray(source.visible_teams)
      ? source.visible_teams
      : [],
    team: source.team || '',
    amount: typeof source.amount === 'number' ? source.amount : Number(source.amount) || 0,
    startDate: source.startDate || source.start_date || '',
    targetEndDate: source.targetEndDate || source.target_end_date || '',
    priority: source.priority || 'Medium',
    status: source.status || 'Not Started',
    riskLevel: source.riskLevel || 'Low',
    progress: typeof source.progress === 'number' ? source.progress : 0,
    referenceLinks: links,
    notes,
    createdBy: source.createdBy || source.created_by || source.userId || '',
    createdAt: source.createdAt || source.created_at || new Date().toISOString(),
    updatedAt: source.updatedAt || source.updated_at || source.createdAt || source.created_at || new Date().toISOString(),
    lastUpdated: source.lastUpdated || source.updatedAt || source.updated_at || source.createdAt || source.created_at || new Date().toISOString(),
  };
}

function normalizeClientGroupMeta(raw: any): ClientProjectGroupMeta | null {
  if (!raw || typeof raw !== 'object') return null;
  if (typeof raw.client !== 'string' || !Array.isArray(raw.projectIds)) return null;
  const highestPriority = raw.highestPriority;
  if (highestPriority !== 'Low' && highestPriority !== 'Medium' && highestPriority !== 'High' && highestPriority !== 'Critical') {
    return null;
  }

  const projectIds = raw.projectIds.filter((value: any) => typeof value === 'string');
  return {
    client: raw.client.trim() || 'Unassigned Client',
    projectIds,
    totalProjects: typeof raw.totalProjects === 'number' ? raw.totalProjects : projectIds.length,
    totalAmount: typeof raw.totalAmount === 'number' ? raw.totalAmount : 0,
    highestPriority,
    overallProgress: typeof raw.overallProgress === 'number' ? raw.overallProgress : 0,
  };
}

function normalizeUser(raw: any): User | null {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string') return null;
  const name = raw.name || raw.fullName || raw.email || 'User';
  const teams = Array.isArray(raw.teams)
    ? raw.teams.filter((team: any) => typeof team === 'string' && team.trim()).map((team: string) => team.trim())
    : [];
  return {
    id: raw.id,
    email: raw.email || '',
    name,
    fullName: raw.fullName || name,
    role: raw.role === 'admin' || raw.role === 'team_lead' ? raw.role : 'user',
    isActive: raw.isActive !== false,
    team: typeof raw.team === 'string' ? raw.team.trim() : (teams[0] || ''),
    teams,
  };
}

export function ProjectsPage() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const role = user?.role;
  const canCreate = canCreateProject(role);
  const canManageVisibility = canManageTeamSettings(role);

  const [projects, setProjects] = useState<Project[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const refreshInFlightRef = useRef(false);
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [editingProject, setEditingProject] = useState<Project | null>(null);
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);
  const [selectedProject, setSelectedProject] = useState<Project | null>(null);
  const [isDetailsOpen, setIsDetailsOpen] = useState(false);
  const [noteInput, setNoteInput] = useState('');
  const [isSavingNote, setIsSavingNote] = useState(false);
  const [driveLinkInput, setDriveLinkInput] = useState('');
  const [isSavingDriveLink, setIsSavingDriveLink] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [showCompleted, setShowCompleted] = useState(false);
  const [priorityFilter, setPriorityFilter] = useState<string>('all');
  const [projectTypeFilter, setProjectTypeFilter] = useState<string>('all');
  const [proposalStageFilter, setProposalStageFilter] = useState<string>('all');
  const [clientGroupMeta, setClientGroupMeta] = useState<ClientProjectGroupMeta[]>([]);
  const [isGroupedServerSide, setIsGroupedServerSide] = useState(false);
  const importFileInput = useRef<HTMLInputElement>(null);
  const [isImportOpen, setIsImportOpen] = useState(false);
  const [importFileName, setImportFileName] = useState('');
  const [importPreview, setImportPreview] = useState<ProjectImportPreview | null>(null);
  const [isImporting, setIsImporting] = useState(false);

  const importableCount = importPreview?.rows.filter(
    (row) => !row.issue && !row.duplicate && !row.imported,
  ).length || 0;
  const duplicateCount = importPreview?.rows.filter((row) => row.duplicate).length || 0;
  const invalidCount = importPreview?.rows.filter((row) => Boolean(row.issue)).length || 0;
  const importedCount = importPreview?.rows.filter((row) => row.imported).length || 0;
  const completedProjectCount = useMemo(
    () => projects.filter((project) => project.status === 'Completed').length,
    [projects],
  );

  useEffect(() => {
    loadData();

    const refreshVisibleProjects = () => {
      if (document.visibilityState === 'visible') {
        void loadData(false, false);
      }
    };
    const intervalId = window.setInterval(refreshVisibleProjects, 20_000);
    window.addEventListener('focus', refreshVisibleProjects);
    document.addEventListener('visibilitychange', refreshVisibleProjects);

    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener('focus', refreshVisibleProjects);
      document.removeEventListener('visibilitychange', refreshVisibleProjects);
    };
  }, []);

  const filteredProjects = useMemo(() => {
    let filtered = [...projects];

    if (!showCompleted && statusFilter !== 'Completed') {
      filtered = filtered.filter((project) => project.status !== 'Completed');
    }

    if (searchTerm.trim()) {
      const query = searchTerm.toLowerCase();
      filtered = filtered.filter((project) =>
        project.projectName.toLowerCase().includes(query) ||
        project.client.toLowerCase().includes(query) ||
        project.projectType.toLowerCase().includes(query) ||
        (project.accountManager || '').toLowerCase().includes(query) ||
        (project.techAssignedNames || []).join(' ').toLowerCase().includes(query),
      );
    }

    if (statusFilter !== 'all') {
      filtered = filtered.filter((project) => project.status === statusFilter);
    }

    if (priorityFilter !== 'all') {
      filtered = filtered.filter((project) => project.priority === priorityFilter);
    }

    if (projectTypeFilter !== 'all') {
      filtered = filtered.filter((project) => project.projectType === projectTypeFilter);
    }

    if (proposalStageFilter !== 'all') {
      filtered = filtered.filter((project) => project.projectType === 'proposal' && project.proposalStage === proposalStageFilter);
    }

    return filtered;
  }, [projects, searchTerm, statusFilter, showCompleted, priorityFilter, projectTypeFilter, proposalStageFilter]);
  const hasActiveProjectFilters = useMemo(
    () =>
      searchTerm.trim().length > 0 ||
      statusFilter !== 'all' ||
      priorityFilter !== 'all' ||
      projectTypeFilter !== 'all' ||
      proposalStageFilter !== 'all' ||
      !showCompleted,
    [searchTerm, statusFilter, priorityFilter, projectTypeFilter, proposalStageFilter, showCompleted],
  );
  const filteredProjectsById = useMemo(
    () => new Map(filteredProjects.map((project) => [project.id, project])),
    [filteredProjects],
  );
  const groupedProjects = useMemo<ClientProjectGroup[]>(() => {
    if (!hasActiveProjectFilters && isGroupedServerSide && clientGroupMeta.length > 0) {
      return clientGroupMeta
        .map((meta) => {
          const clientProjects = meta.projectIds
            .map((id) => filteredProjectsById.get(id))
            .filter((project): project is Project => Boolean(project));

          if (clientProjects.length === 0) return null;
          return {
            client: meta.client,
            totalProjects: meta.totalProjects,
            totalAmount: meta.totalAmount,
            highestPriority: meta.highestPriority,
            overallProgress: meta.overallProgress,
            projects: clientProjects,
          };
        })
        .filter((group): group is ClientProjectGroup => group !== null);
    }

    return buildClientGroups(filteredProjects);
  }, [hasActiveProjectFilters, isGroupedServerSide, clientGroupMeta, filteredProjectsById, filteredProjects]);
  const availableTeams = useMemo(
    () =>
      normalizeUnique([
        ...DEFAULT_TEAMS,
        ...projects.map((project) => project.team || ''),
        ...projects.flatMap((project) => project.visibleTeams || []),
      ]),
    [projects],
  );
  const currentUserDefaultTeam = useMemo(() => {
    if (!user?.id) return '';
    const current = users.find((entry) => entry.id === user.id);
    if (!current) return '';
    if (typeof current.team === 'string' && current.team.trim()) return current.team.trim();
    if (Array.isArray(current.teams) && current.teams[0]) return current.teams[0];
    return '';
  }, [users, user?.id]);

  async function loadData(showLoading = true, includeUsers = true) {
    if (refreshInFlightRef.current) return;
    refreshInFlightRef.current = true;
    if (showLoading) setIsLoading(true);
    try {
      const [projectsResponse, usersResponse] = await Promise.all([
        apiClient.getProjects(),
        includeUsers ? apiClient.getUsers() : Promise.resolve(null),
      ]);

      const normalizedProjects = (projectsResponse.projects || [])
        .map(normalizeProject)
        .filter((project): project is Project => project !== null);
      const normalizedClientGroups = (projectsResponse.clientGroups || [])
        .map(normalizeClientGroupMeta)
        .filter((group): group is ClientProjectGroupMeta => group !== null);
      setProjects(normalizedProjects);
      if (usersResponse) {
        const normalizedUsers = (usersResponse.users || [])
          .map(normalizeUser)
          .filter((entry): entry is User => entry !== null && entry.isActive);
        setUsers(normalizedUsers);
      }
      setClientGroupMeta(normalizedClientGroups);
      setIsGroupedServerSide(projectsResponse.groupedServerSide === true && normalizedClientGroups.length > 0);
    } catch (error: any) {
      if (showLoading) toast.error(error.message || 'Failed to load projects');
      console.error('Load projects error:', error);
    } finally {
      refreshInFlightRef.current = false;
      if (showLoading) setIsLoading(false);
    }
  }

  async function handleExportProjects() {
    try {
      const { exportProjectsToExcel } = await import('../lib/projectExcel');
      await exportProjectsToExcel(projects);
      toast.success('Projects exported to Excel');
    } catch (error: any) {
      toast.error(error.message || 'Failed to export projects');
    }
  }

  async function handleImportFile(event: React.ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;

    if (!/\.(xlsx|xlsm|xls)$/i.test(file.name)) {
      toast.error('Choose an Excel workbook (.xlsx, .xlsm, or .xls)');
      return;
    }
    if (file.size > 20 * 1024 * 1024) {
      toast.error('Excel files must be 20 MB or smaller');
      return;
    }

    try {
      const { parseProjectWorkbook } = await import('../lib/projectExcel');
      const preview = await parseProjectWorkbook(await file.arrayBuffer(), projects, currentUserDefaultTeam);
      setImportFileName(file.name);
      setImportPreview(preview);
      setIsImportOpen(true);
    } catch (error: any) {
      toast.error(error.message || 'Could not read the Excel workbook');
    }
  }

  async function handleImportProjects() {
    if (!canCreate || !importPreview || isImporting) return;

    const nextRows = importPreview.rows.map((row) => ({ ...row }));
    let importedNow = 0;
    let failedNow = 0;
    setIsImporting(true);

    try {
      for (let index = 0; index < nextRows.length; index += 1) {
        const row = nextRows[index];
        if (!row.project || row.issue || row.duplicate || row.imported) continue;

        try {
          await apiClient.createProject(row.project);
          nextRows[index] = { ...row, imported: true, serverError: undefined };
          importedNow += 1;
        } catch (error: any) {
          nextRows[index] = {
            ...row,
            serverError: error.message || 'The project could not be created.',
          };
          failedNow += 1;
        }

        setImportPreview({ ...importPreview, rows: [...nextRows] });
      }

      await loadData();
      setImportPreview({ ...importPreview, rows: nextRows });
      if (importedNow > 0) {
        toast.success(importedNow + (importedNow === 1 ? ' project imported' : ' projects imported'));
      }
      if (failedNow > 0) {
        toast.error(failedNow + (failedNow === 1 ? ' row failed. Review it and retry.' : ' rows failed. Review them and retry.'));
      }
    } finally {
      setIsImporting(false);
    }
  }

  async function handleSubmit(data: ProjectFormData) {
    if (!canCreate) {
      toast.error('You do not have permission to create projects');
      return;
    }

    try {
      if (editingProject) {
        if (!canEditProject(role, editingProject, user?.id)) {
          toast.error('You do not have permission to edit this project');
          return;
        }
        const { project } = await apiClient.updateProject(editingProject.id, data);
        const normalized = normalizeProject(project);
        if (normalized) {
          setProjects((prev) => prev.map((entry) => (entry.id === normalized.id ? normalized : entry)));
        }
        toast.success('Project updated successfully');
      } else {
        const { project } = await apiClient.createProject(data);
        const normalized = normalizeProject(project);
        if (normalized) {
          setProjects((prev) => [normalized, ...prev]);
        }
        toast.success('Project created successfully');
      }

      setIsDialogOpen(false);
      setEditingProject(null);
    } catch (error: any) {
      toast.error(error.message || 'Failed to save project');
      console.error('Save project error:', error);
    }
  }

  async function handleDelete(id: string) {
    const targetProject = projects.find((project) => project.id === id);
    if (!targetProject || !canDeleteProject(role, targetProject, user?.id)) {
      toast.error('You do not have permission to delete projects');
      return;
    }

    try {
      await apiClient.deleteProject(id);
      setProjects((prev) => prev.filter((project) => project.id !== id));
      if (selectedProject?.id === id) {
        setSelectedProject(null);
        setIsDetailsOpen(false);
      }
      setDeleteConfirmId(null);
      toast.success('Project deleted successfully');
    } catch (error: any) {
      toast.error(error.message || 'Failed to delete project');
      console.error('Delete project error:', error);
    }
  }

  function handleEdit(project: Project) {
    if (!canEditProject(role, project, user?.id)) return;
    setEditingProject(project);
    setIsDialogOpen(true);
  }

  function handleView(project: Project) {
    setSelectedProject(project);
    setDriveLinkInput(project.driveLink || '');
    setIsDetailsOpen(true);
  }

  async function handleAddNote() {
    if (!selectedProject?.id || !noteInput.trim()) return;

    setIsSavingNote(true);
    try {
      const { project } = await apiClient.addProjectNote(selectedProject.id, noteInput.trim());
      const normalized = normalizeProject(project);
      if (normalized) {
        setProjects((prev) => prev.map((entry) => (entry.id === normalized.id ? normalized : entry)));
        setSelectedProject(normalized);
      }
      setNoteInput('');
      toast.success('Note added');
    } catch (error: any) {
      toast.error(error.message || 'Failed to add note');
    } finally {
      setIsSavingNote(false);
    }
  }

  function isValidHttpUrl(value: string) {
    try {
      const parsed = new URL(value);
      return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
      return false;
    }
  }

  async function handleSaveDriveLink() {
    if (!selectedProject?.id) return;
    if (!canEditProject(role, selectedProject, user?.id)) {
      toast.error('You do not have permission to edit this project');
      return;
    }

    const trimmed = driveLinkInput.trim();
    if (trimmed && !isValidHttpUrl(trimmed)) {
      toast.error('Please enter a valid http/https URL');
      return;
    }

    setIsSavingDriveLink(true);
    try {
      const { project } = await apiClient.updateProject(selectedProject.id, {
        ...selectedProject,
        driveLink: trimmed,
      });
      const normalized = normalizeProject(project);
      if (normalized) {
        setProjects((prev) => prev.map((entry) => (entry.id === normalized.id ? normalized : entry)));
        setSelectedProject(normalized);
        setDriveLinkInput(normalized.driveLink || '');
      }
      toast.success('Drive link saved');
    } catch (error: any) {
      toast.error(error.message || 'Failed to save drive link');
    } finally {
      setIsSavingDriveLink(false);
    }
  }

  function handleCloseDialog() {
    setIsDialogOpen(false);
    setEditingProject(null);
  }

  function formatDate(value: string) {
    if (!value) return '-';
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) return value;
    return parsed.toLocaleDateString();
  }

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-full">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-3xl font-bold text-gray-900">Projects</h1>
          <p className="text-gray-500 mt-1">Manage project ownership, visibility, and references</p>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button variant="outline" onClick={handleExportProjects} disabled={projects.length === 0} className="gap-2">
            <Download className="w-4 h-4" />
            Export Excel
          </Button>

          {canCreate ? (
            <>
              <input
                ref={importFileInput}
                type="file"
                accept=".xlsx,.xlsm,.xls"
                className="hidden"
                onChange={handleImportFile}
              />
              <Button variant="outline" onClick={() => importFileInput.current?.click()} className="gap-2">
                <Upload className="w-4 h-4" />
                Import Excel
              </Button>
              <Button variant="outline" onClick={() => navigate('/projects/new/ews')} className="gap-2 border-blue-200 text-blue-700 hover:bg-blue-50">
                <FileSpreadsheet className="w-4 h-4" />
                Start with EWS
              </Button>

              <Dialog open={isImportOpen} onOpenChange={(open) => { if (!isImporting) setIsImportOpen(open); }}>
                <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
                  <DialogHeader>
                    <DialogTitle>Import projects from Excel</DialogTitle>
                    <DialogDescription>
                      {importFileName ? 'Review ' + importFileName + ' before adding projects.' : 'Review the project rows before adding them.'}
                    </DialogDescription>
                  </DialogHeader>

                  <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-sm">
                    <div className="rounded-md border p-3"><strong>{importableCount}</strong><div className="text-gray-500">Ready to import</div></div>
                    <div className="rounded-md border p-3"><strong>{duplicateCount}</strong><div className="text-gray-500">Already present</div></div>
                    <div className="rounded-md border p-3"><strong>{invalidCount}</strong><div className="text-gray-500">Needs review</div></div>
                    <div className="rounded-md border p-3"><strong>{importedCount}</strong><div className="text-gray-500">Imported</div></div>
                  </div>

                  {importPreview?.skippedRows ? (
                    <p className="text-sm text-gray-500">
                      {importPreview.skippedRows} blank, summary, or placeholder rows will be skipped.
                    </p>
                  ) : null}

                  {importPreview?.rows.length ? (
                    <div className="max-h-72 overflow-y-auto rounded-md border divide-y">
                      {importPreview.rows.slice(0, 10).map((row) => (
                        <div key={row.rowNumber} className="flex items-start justify-between gap-4 p-3 text-sm">
                          <div className="min-w-0">
                            <p className="font-medium truncate">{row.project.projectName || 'Unnamed project'}</p>
                            <p className="text-gray-500 truncate">
                              Row {row.rowNumber} · {row.project.client || 'No account'} · {row.project.accountManager || 'No AE'}
                            </p>
                            {row.issue || row.serverError ? (
                              <p className="mt-1 text-xs text-red-600">{row.issue || row.serverError}</p>
                            ) : null}
                          </div>
                          <span className="shrink-0 text-xs text-gray-500">
                            {row.imported ? 'Imported' : row.serverError ? 'Failed' : row.issue ? 'Needs review' : row.duplicate ? 'Already present' : 'Ready'}
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="rounded-md border p-4 text-sm text-gray-500">No project rows were found in this sheet.</p>
                  )}
                  {importPreview && importPreview.rows.length > 10 ? (
                    <p className="text-xs text-gray-500">Showing the first 10 of {importPreview.rows.length} project rows.</p>
                  ) : null}

                  <div className="flex justify-end gap-2">
                    <Button variant="outline" onClick={() => setIsImportOpen(false)} disabled={isImporting}>
                      Close
                    </Button>
                    <Button onClick={handleImportProjects} disabled={isImporting || importableCount === 0} className="gap-2">
                      <FileSpreadsheet className="w-4 h-4" />
                      {isImporting ? 'Importing...' : importableCount > 0 ? 'Import ' + importableCount + ' Projects' : importedCount > 0 ? 'Import Complete' : 'No Projects to Import'}
                    </Button>
                  </div>
                </DialogContent>
              </Dialog>

              <Dialog open={isDialogOpen} onOpenChange={setIsDialogOpen}>
                <DialogTrigger asChild>
                  <Button onClick={() => setEditingProject(null)} className="gap-2">
                    <Plus className="w-4 h-4" />
                    New Project
                  </Button>
                </DialogTrigger>
                <DialogContent className="max-w-4xl max-h-[90vh] overflow-y-auto">
                  <DialogHeader>
                    <DialogTitle>{editingProject ? 'Edit Project' : 'Create New Project'}</DialogTitle>
                  </DialogHeader>
                  <ProjectForm
                    initialData={editingProject || undefined}
                    users={users}
                    canManageVisibility={canManageVisibility}
                    existingTeams={availableTeams}
                    defaultTeam={editingProject ? editingProject.team : currentUserDefaultTeam}
                    onSubmit={handleSubmit}
                    onCancel={handleCloseDialog}
                  />
                </DialogContent>
              </Dialog>
            </>
          ) : (
            <div className="text-sm text-gray-500">Read-only access</div>
          )}
        </div>
      </div>

      <div className="bg-white p-4 rounded-lg shadow space-y-4">
        <div className="grid grid-cols-1 md:grid-cols-3 xl:grid-cols-6 gap-4">
          <div className="md:col-span-2">
            <div className="relative">
              <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 text-gray-400 w-4 h-4" />
              <Input
                placeholder="Search by project, client, account manager, or pre-sales..."
                value={searchTerm}
                onChange={(event) => setSearchTerm(event.target.value)}
                className="pl-10"
              />
            </div>
          </div>
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger>
              <SelectValue placeholder="Status" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Statuses</SelectItem>
              <SelectItem value="Not Started">Not Started</SelectItem>
              <SelectItem value="In Progress">In Progress</SelectItem>
              <SelectItem value="On Hold">On Hold</SelectItem>
              <SelectItem value="Completed">Completed</SelectItem>
              <SelectItem value="Cancelled">Cancelled</SelectItem>
            </SelectContent>
          </Select>
          <Select value={priorityFilter} onValueChange={setPriorityFilter}>
            <SelectTrigger>
              <SelectValue placeholder="Priority" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Priorities</SelectItem>
              <SelectItem value="Low">Low</SelectItem>
              <SelectItem value="Medium">Medium</SelectItem>
              <SelectItem value="High">High</SelectItem>
              <SelectItem value="Critical">Critical</SelectItem>
            </SelectContent>
          </Select>
          <Select value={projectTypeFilter} onValueChange={setProjectTypeFilter}>
            <SelectTrigger>
              <SelectValue placeholder="Project Type" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Project Types</SelectItem>
              <SelectItem value="proposal">Proposal</SelectItem>
              <SelectItem value="project">Project</SelectItem>
            </SelectContent>
          </Select>
          <Select value={proposalStageFilter} onValueChange={setProposalStageFilter}>
            <SelectTrigger>
              <SelectValue placeholder="Proposal Stage" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Proposal Stages</SelectItem>
              {['Draft', 'Design', 'Pricing', 'Review', 'Submitted', 'Negotiation', 'Won', 'Lost'].map((stage) => (
                <SelectItem key={stage} value={stage}>{stage}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex justify-end">
          <label className="flex cursor-pointer items-center gap-2 text-sm text-gray-600">
            <input
              type="checkbox"
              checked={showCompleted}
              onChange={(event) => setShowCompleted(event.target.checked)}
              className="h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
            />
            Show completed ({completedProjectCount})
          </label>
        </div>
      </div>

      <div className="bg-white rounded-lg shadow">
        <ProjectsTable
          clientGroups={groupedProjects}
          canShowVisibility={canManageVisibility}
          canEditProject={(project) => canEditProject(role, project, user?.id)}
          canDeleteProject={(project) => canDeleteProject(role, project, user?.id)}
          onView={handleView}
          onOpenEws={(project) => navigate(`/projects/${project.id}/ews`)}
          onEdit={handleEdit}
          onDelete={(id) => setDeleteConfirmId(id)}
        />
      </div>

      <AlertDialog open={deleteConfirmId !== null} onOpenChange={() => setDeleteConfirmId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Are you sure?</AlertDialogTitle>
            <AlertDialogDescription>
              This will permanently delete the project and all associated tasks.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => deleteConfirmId && handleDelete(deleteConfirmId)}
              className="bg-red-600 hover:bg-red-700"
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog
        open={isDetailsOpen}
        onOpenChange={(open) => {
          setIsDetailsOpen(open);
          if (!open) {
            setSelectedProject(null);
            setNoteInput('');
            setDriveLinkInput('');
          }
        }}
      >
        <DialogContent className="w-[calc(100vw-2rem)] max-w-4xl max-h-[90vh] overflow-x-hidden overflow-y-auto sm:max-w-4xl">
          <DialogHeader>
            <DialogTitle>Project Details</DialogTitle>
          </DialogHeader>

          {selectedProject ? (
            <div className="min-w-0 space-y-4">
              <div className="grid min-w-0 grid-cols-1 gap-4 md:grid-cols-2">
                <div className="min-w-0">
                  <p className="text-xs uppercase tracking-wide text-gray-500">Project Name</p>
                  <p className="break-words text-sm font-medium text-gray-900">{selectedProject.projectName}</p>
                </div>
                <div className="min-w-0">
                  <p className="text-xs uppercase tracking-wide text-gray-500">Client</p>
                  <p className="break-words text-sm text-gray-900">{selectedProject.client || '-'}</p>
                </div>
                <div className="min-w-0">
                  <p className="text-xs uppercase tracking-wide text-gray-500">Project Type</p>
                  <p className="text-sm text-gray-900">
                    {selectedProject.projectType === 'proposal' ? 'Proposal' : 'Project'}
                  </p>
                </div>
                {selectedProject.projectType === 'proposal' && (
                  <div className="min-w-0">
                    <p className="text-xs uppercase tracking-wide text-gray-500">Proposal Stage</p>
                    <p className="break-words text-sm text-gray-900">{selectedProject.proposalStage}</p>
                  </div>
                )}
                <div className="min-w-0">
                  <p className="text-xs uppercase tracking-wide text-gray-500">P.O. Number</p>
                  <p className="break-words text-sm text-gray-900">{selectedProject.purchaseOrderNo || '-'}</p>
                </div>
                <div className="min-w-0">
                  <p className="text-xs uppercase tracking-wide text-gray-500">Sales Type</p>
                  <p className="break-words text-sm text-gray-900">{selectedProject.salesType || '-'}</p>
                </div>
                <div className="min-w-0">
                  <p className="text-xs uppercase tracking-wide text-gray-500">Month</p>
                  <p className="break-words text-sm text-gray-900">{selectedProject.projectMonth || '-'}</p>
                </div>
              </div>

              <div className="min-w-0">
                <p className="text-xs uppercase tracking-wide text-gray-500">Description</p>
                <p className="break-words whitespace-pre-wrap text-sm text-gray-900">{selectedProject.description || '-'}</p>
              </div>

              <div className="min-w-0 space-y-2">
                <p className="text-xs uppercase tracking-wide text-gray-500">Project Drive Link</p>
                <Input
                  value={driveLinkInput}
                  onChange={(event) => setDriveLinkInput(event.target.value)}
                  placeholder="https://drive.google.com/..."
                  disabled={!canEditProject(role, selectedProject, user?.id)}
                />
                <div className="flex items-center justify-between gap-2">
                  <div className="text-xs text-gray-500 truncate">
                    {selectedProject.driveLink ? selectedProject.driveLink : 'No drive link set.'}
                  </div>
                  <div className="flex gap-2">
                    {selectedProject.driveLink ? (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => window.open(selectedProject.driveLink, '_blank')}
                      >
                        Open Link
                      </Button>
                    ) : null}
                    {canEditProject(role, selectedProject, user?.id) ? (
                      <Button
                        size="sm"
                        onClick={handleSaveDriveLink}
                        disabled={isSavingDriveLink}
                      >
                        {isSavingDriveLink ? 'Saving...' : 'Save Link'}
                      </Button>
                    ) : null}
                  </div>
                </div>
              </div>

              <div className="grid min-w-0 grid-cols-1 gap-4 md:grid-cols-2">
                <div className="min-w-0">
                  <p className="text-xs uppercase tracking-wide text-gray-500">Account Manager</p>
                  <p className="break-words text-sm text-gray-900">{selectedProject.accountManager || '-'}</p>
                </div>
                <div className="min-w-0">
                  <p className="text-xs uppercase tracking-wide text-gray-500">Team / Department</p>
                  <p className="break-words text-sm text-gray-900">{selectedProject.team || '-'}</p>
                </div>
                <div className="min-w-0">
                  <p className="text-xs uppercase tracking-wide text-gray-500">Amount</p>
                  <p className="text-sm text-gray-900">{amountFormatter.format(selectedProject.amount || 0)}</p>
                </div>
                <div className="min-w-0">
                  <p className="text-xs uppercase tracking-wide text-gray-500">Start Date</p>
                  <p className="text-sm text-gray-900">{formatDate(selectedProject.startDate)}</p>
                </div>
                <div className="min-w-0">
                  <p className="text-xs uppercase tracking-wide text-gray-500">Target End Date</p>
                  <p className="text-sm text-gray-900">{formatDate(selectedProject.targetEndDate)}</p>
                </div>
              </div>

              <div className="space-y-2">
                <p className="text-xs uppercase tracking-wide text-gray-500">Notes</p>
                <div className="space-y-2 rounded-md border p-3 max-h-40 overflow-y-auto">
                  {selectedProject.notes.length === 0 ? (
                    <p className="text-sm text-gray-500">No notes yet.</p>
                  ) : (
                    selectedProject.notes.map((note) => (
                      <div key={note.id} className="rounded bg-gray-50 p-2">
                        <p className="text-sm text-gray-900 whitespace-pre-wrap">{note.body}</p>
                        <p className="text-xs text-gray-500 mt-1">
                          {note.createdByName || 'Unknown'} • {formatDate(note.createdAt)}
                        </p>
                      </div>
                    ))
                  )}
                </div>
                <Textarea
                  value={noteInput}
                  onChange={(event) => setNoteInput(event.target.value)}
                  rows={3}
                  placeholder="Add a project note..."
                />
                <div className="flex justify-end">
                  <Button onClick={handleAddNote} disabled={isSavingNote || !noteInput.trim()}>
                    {isSavingNote ? 'Saving...' : 'Add Note'}
                  </Button>
                </div>
              </div>
            </div>
          ) : (
            <p className="text-sm text-gray-500">No project selected.</p>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
