import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { ArrowLeft, ArrowRightLeft, Download, FileSpreadsheet, History, Maximize2, Minimize2, Plus, Save, Upload } from 'lucide-react';
import { toast } from 'sonner';
import { useAuth } from '../contexts/AuthContext';
import { apiClient } from '../lib/api';
import type { EwsWorkbookRecord, ProjectActivityEvent } from '../lib/api';
import { canEditProject } from '../lib/permissions';
import {
  applyEwsCellEdit,
  EwsCellEdit,
  EwsFormulaResult,
  EwsWorkbook,
  extractEwsProducts,
  getAddress,
  getCellDisplayValue,
  getCellInputValue,
  getCellMerges,
  getCellStyle,
  getColumnLabel,
  getVisibleEwsSheetNames,
  getUsedBounds,
  MAX_EWS_FILE_BYTES,
  patchEwsWorkbook,
  readEwsWorkbook,
  recalculateEwsFormulas,
  workbookFromBase64,
  workbookToBase64,
} from '../lib/ewsWorkbook';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../components/ui/select';
import type { Project, ProposalStage } from '../types';

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

function downloadBytes(bytes: Uint8Array, fileName: string) {
  const blob = new Blob([bytes], { type: XLSX_MIME });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  URL.revokeObjectURL(url);
}

function getCellNumber(address: string): { row: number; column: number } {
  const match = /^(\$?[A-Z]{1,3})\$?(\d+)$/.exec(address);
  if (!match) return { row: 1, column: 1 };
  let column = 0;
  for (const letter of match[1].replace('$', '')) column = column * 26 + letter.charCodeAt(0) - 64;
  return { row: Number(match[2]), column };
}

export function EwsEditorPage() {
  const { projectId = '' } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const worksheetContainerRef = useRef<HTMLDivElement>(null);
  const ignoreNextCellBlurRef = useRef(false);
  const originalBytesRef = useRef<Uint8Array | null>(null);
  const workbookRef = useRef<EwsWorkbook | null>(null);
  const editedCellsRef = useRef<Map<string, EwsCellEdit>>(new Map());
  const [project, setProject] = useState<Project | null>(null);
  const [ewsRecord, setEwsRecord] = useState<EwsWorkbookRecord | null>(null);
  const [fileName, setFileName] = useState('');
  const [activeSheetName, setActiveSheetName] = useState('');
  const [selectedCell, setSelectedCell] = useState('A1');
  const [formulaInput, setFormulaInput] = useState('');
  const [workbookRevision, setWorkbookRevision] = useState(0);
  const [visibleRowsExtra, setVisibleRowsExtra] = useState(0);
  const [editedCells, setEditedCells] = useState<EwsCellEdit[]>([]);
  const [formulaResults, setFormulaResults] = useState<EwsFormulaResult[]>([]);
  const [isEditingCell, setIsEditingCell] = useState(false);
  const [cellDraft, setCellDraft] = useState('');
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [isDirty, setIsDirty] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [activityEvents, setActivityEvents] = useState<ProjectActivityEvent[]>([]);
  const [isUpdatingStage, setIsUpdatingStage] = useState(false);
  const [isConverting, setIsConverting] = useState(false);
  const [isWorksheetFullscreen, setIsWorksheetFullscreen] = useState(false);

  const workbook = workbookRef.current;
  const sheetNames = workbook ? getVisibleEwsSheetNames(workbook) : [];
  const activeSheet = workbook?.Sheets[activeSheetName];
  const activeSheetBounds = useMemo(
    () => workbook && activeSheetName ? getUsedBounds(workbook, activeSheetName) : { rows: 25, columns: 10 },
    [workbookRevision, workbook, activeSheetName],
  );
  const visibleRows = Math.min(5_000, activeSheetBounds.rows + visibleRowsExtra);
  const mergeLookup = useMemo(
    () => workbook && activeSheetName ? getCellMerges(workbook, activeSheetName) : new Map(),
    [workbookRevision, workbook, activeSheetName],
  );
  const canEdit = project ? canEditProject(user?.role, project, user?.id) : false;
  const productCount = useMemo(
    () => workbook ? extractEwsProducts(workbook).length : 0,
    [workbookRevision, workbook],
  );

  useEffect(() => {
    let isCancelled = false;

    async function loadEditor() {
      setIsLoading(true);
      setLoadError('');
      try {
        const projectsResponse = await apiClient.getProjects();
        const visibleProject = (projectsResponse.projects || []).find((entry: Project) => entry.id === projectId);
        if (!visibleProject) throw new Error('Project not found or you do not have access to it.');
        const { ews } = await apiClient.getProjectEws(projectId);
        const activity = await apiClient.getProjectActivity(projectId).catch(() => ({ events: [] }));
        if (isCancelled) return;
        setProject(visibleProject);
        setActivityEvents(activity.events || []);

        if (ews?.fileBase64) {
          const bytes = workbookFromBase64(ews.fileBase64);
          const parsedWorkbook = readEwsWorkbook(bytes);
          originalBytesRef.current = bytes;
          workbookRef.current = parsedWorkbook;
          setEwsRecord(ews);
          setFileName(ews.fileName);
          setActiveSheetName(getVisibleEwsSheetNames(parsedWorkbook)[0] || parsedWorkbook.SheetNames[0]);
          setWorkbookRevision((revision) => revision + 1);
          setIsDirty(false);
        } else {
          originalBytesRef.current = null;
          workbookRef.current = null;
          setEwsRecord(null);
          setFileName('');
          setActiveSheetName('');
          setIsDirty(false);
        }
      } catch (error: any) {
        if (!isCancelled) setLoadError(error.message || 'Failed to load the EWS workbook.');
      } finally {
        if (!isCancelled) setIsLoading(false);
      }
    }

    loadEditor();
    return () => { isCancelled = true; };
  }, [projectId]);

  useEffect(() => {
    if (!activeSheet) {
      setFormulaInput('');
      return;
    }
    setFormulaInput(getCellInputValue(activeSheet[selectedCell] as any));
  }, [activeSheet, activeSheetName, selectedCell, workbookRevision]);

  useEffect(() => {
    const syncFullscreenState = () => {
      setIsWorksheetFullscreen(document.fullscreenElement === worksheetContainerRef.current);
    };
    document.addEventListener('fullscreenchange', syncFullscreenState);
    return () => document.removeEventListener('fullscreenchange', syncFullscreenState);
  }, []);

  async function toggleWorksheetFullscreen() {
    const worksheetContainer = worksheetContainerRef.current;
    if (!worksheetContainer) return;

    try {
      if (document.fullscreenElement === worksheetContainer) {
        await document.exitFullscreen();
      } else {
        await worksheetContainer.requestFullscreen();
      }
    } catch {
      toast.error('Full screen is not available in this browser.');
    }
  }

  function markCellsEdited(changes: EwsCellEdit[]) {
    const currentWorkbook = workbookRef.current;
    if (!currentWorkbook || !canEdit || changes.length === 0) return;
    try {
      for (const change of changes) {
        applyEwsCellEdit(currentWorkbook, change.sheetName, change.address, change.input);
        editedCellsRef.current.set(`${change.sheetName}!${change.address}`, change);
      }
      const nextEdits = Array.from(editedCellsRef.current.values());
      const recalculated = recalculateEwsFormulas(currentWorkbook);
      setEditedCells(nextEdits);
      setFormulaResults(recalculated);
      setIsDirty(true);
      setWorkbookRevision((revision) => revision + 1);
    } catch (error: any) {
      toast.error(error.message || 'Could not update this cell.');
    }
  }

  function markCellEdited(sheetName: string, address: string, input: string) {
    markCellsEdited([{ sheetName, address, input }]);
  }

  async function handleUpload(event: React.ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    if (!/\.xlsx$/i.test(file.name)) {
      toast.error('Choose an Excel workbook in .xlsx format.');
      return;
    }
    if (file.size > MAX_EWS_FILE_BYTES) {
      toast.error('EWS workbooks must be 4 MB or smaller.');
      return;
    }

    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const parsedWorkbook = readEwsWorkbook(bytes);
      workbookRef.current = parsedWorkbook;
      originalBytesRef.current = bytes;
      editedCellsRef.current.clear();
      setEditedCells([]);
      setFormulaResults([]);
      setEwsRecord(null);
      setFileName(file.name);
      setActiveSheetName(getVisibleEwsSheetNames(parsedWorkbook)[0] || parsedWorkbook.SheetNames[0]);
      setSelectedCell('A1');
      setVisibleRowsExtra(0);
      setWorkbookRevision((revision) => revision + 1);
      setIsDirty(true);
      toast.success('Workbook loaded. Save it to attach it to this project.');
    } catch (error: any) {
      toast.error(error.message || 'Could not read this workbook.');
    }
  }

  async function handleSave() {
    const currentWorkbook = workbookRef.current;
    const originalBytes = originalBytesRef.current;
    if (!currentWorkbook || !originalBytes || !projectId || !canEdit) return;
    setIsSaving(true);
    try {
      const savedBytes = patchEwsWorkbook(originalBytes, currentWorkbook, {
        edits: Array.from(editedCellsRef.current.values()),
        formulaResults,
      });
      const products = extractEwsProducts(currentWorkbook);
      const response = await apiClient.saveProjectEws(projectId, {
        fileName: fileName || 'EWS.xlsx',
        mimeType: XLSX_MIME,
        fileBase64: workbookToBase64(savedBytes),
        products,
      });
      originalBytesRef.current = savedBytes;
      editedCellsRef.current.clear();
      setEditedCells([]);
      setFormulaResults([]);
      setEwsRecord({
        ...response.ews,
        fileBase64: '',
      });
      setIsDirty(false);
      setWorkbookRevision((revision) => revision + 1);
      const activity = await apiClient.getProjectActivity(projectId).catch(() => ({ events: [] }));
      setActivityEvents(activity.events || []);
      toast.success('EWS workbook saved to this project.');
    } catch (error: any) {
      toast.error(error.message || 'Failed to save the EWS workbook.');
    } finally {
      setIsSaving(false);
    }
  }

  function handleDownload() {
    const currentWorkbook = workbookRef.current;
    const originalBytes = originalBytesRef.current;
    if (!currentWorkbook || !originalBytes) return;
    try {
      const bytes = editedCells.length || formulaResults.length
        ? patchEwsWorkbook(originalBytes, currentWorkbook, { edits: editedCells, formulaResults })
        : originalBytes;
      const base = (fileName || 'EWS.xlsx').replace(/\.xlsx$/i, '');
      downloadBytes(bytes, `${base}${isDirty ? '-edited' : ''}.xlsx`);
    } catch (error: any) {
      toast.error(error.message || 'Failed to export this workbook.');
    }
  }

  async function handleProposalStageChange(stage: ProposalStage) {
    if (!project || !canEdit) return;
    setIsUpdatingStage(true);
    try {
      const response = await apiClient.updateProject(project.id, { ...project, proposalStage: stage });
      setProject(response.project as Project);
      const activity = await apiClient.getProjectActivity(project.id).catch(() => ({ events: [] }));
      setActivityEvents(activity.events || []);
      toast.success(`Proposal stage updated to ${stage}.`);
    } catch (error: any) {
      toast.error(error.message || 'Could not update proposal stage.');
    } finally {
      setIsUpdatingStage(false);
    }
  }

  async function handleConvertProposal() {
    if (!project || project.projectType !== 'proposal' || project.proposalStage !== 'Won' || !canEdit) return;
    setIsConverting(true);
    try {
      const response = await apiClient.convertProposalToProject(project.id);
      setProject(response.project as Project);
      const activity = await apiClient.getProjectActivity(project.id).catch(() => ({ events: [] }));
      setActivityEvents(activity.events || []);
      toast.success('Proposal converted. The project is linked to this EWS and its activity history.');
    } catch (error: any) {
      toast.error(error.message || 'Could not convert this proposal.');
    } finally {
      setIsConverting(false);
    }
  }

  function commitFormulaInput() {
    markCellEdited(activeSheetName, selectedCell, formulaInput);
    setIsEditingCell(false);
  }

  function beginCellEdit(initialValue?: string, address = selectedCell) {
    if (!canEdit || !activeSheet) return;
    const value = initialValue ?? getCellInputValue(activeSheet[address] as any);
    setCellDraft(value);
    setIsEditingCell(true);
  }

  function moveSelection(rowDelta: number, columnDelta: number) {
    const current = getCellNumber(selectedCell);
    let row = Math.max(1, Math.min(visibleRows, current.row + rowDelta));
    let column = Math.max(1, Math.min(activeSheetBounds.columns, current.column + columnDelta));
    let address = getAddress(row, column);
    for (let attempt = 0; mergeLookup.get(address) === null && attempt < 20; attempt += 1) {
      const nextRow = Math.max(1, Math.min(visibleRows, row + rowDelta));
      const nextColumn = Math.max(1, Math.min(activeSheetBounds.columns, column + columnDelta));
      if (nextRow === row && nextColumn === column) break;
      row = nextRow;
      column = nextColumn;
      address = getAddress(row, column);
    }
    setSelectedCell(address);
    requestAnimationFrame(() => {
      gridRef.current?.querySelector(`[data-address="${address}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    });
  }

  function handleGridKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.target instanceof HTMLInputElement || !activeSheet || !workbookRef.current) return;
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown' || event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      moveSelection(event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0, event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0);
      return;
    }
    if (event.key === 'Enter' || event.key === 'F2') {
      event.preventDefault();
      beginCellEdit();
      return;
    }
    if (event.key === 'Backspace' || event.key === 'Delete') {
      event.preventDefault();
      markCellEdited(activeSheetName, selectedCell, '');
      return;
    }
    if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      beginCellEdit(event.key);
    }
  }

  function handlePaste(event: React.ClipboardEvent<HTMLDivElement>) {
    const text = event.clipboardData.getData('text/plain');
    if (!text || !activeSheet || !canEdit) return;
    event.preventDefault();
    const start = getCellNumber(selectedCell);
    const rows = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
    if (rows.length && rows[rows.length - 1] === '') rows.pop();
    const changes: EwsCellEdit[] = [];
    rows.forEach((rowText, rowIndex) => {
      rowText.split('\t').forEach((value, columnIndex) => {
        const row = start.row + rowIndex;
        const column = start.column + columnIndex;
        if (row > 5_000 || column > activeSheetBounds.columns) return;
        const address = getAddress(row, column);
        const merge = mergeLookup.get(address);
        if (merge === null) return;
        changes.push({ sheetName: activeSheetName, address, input: value });
      });
    });
    markCellsEdited(changes);
  }

  function handleCopy(event: React.ClipboardEvent<HTMLDivElement>) {
    if (!activeSheet) return;
    event.clipboardData.setData('text/plain', getCellInputValue(activeSheet[selectedCell] as any));
    event.preventDefault();
  }

  if (isLoading) {
    return <div className="flex min-h-64 items-center justify-center text-sm text-gray-500">Loading EWS workbook…</div>;
  }

  if (loadError || !project) {
    return (
      <div className="space-y-4">
        <Button variant="ghost" onClick={() => navigate('/projects')} className="gap-2">
          <ArrowLeft className="h-4 w-4" /> Back to Projects
        </Button>
        <div className="rounded-lg border border-red-200 bg-red-50 p-5 text-sm text-red-700">{loadError || 'Project not found.'}</div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-[1700px] space-y-5">
      <div className="flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between">
        <div className="space-y-2">
          <Button variant="ghost" onClick={() => navigate('/projects')} className="-ml-3 h-8 gap-2 px-3">
            <ArrowLeft className="h-4 w-4" /> Back to Projects
          </Button>
          <div>
            <div className="flex flex-wrap items-center gap-3">
              <h1 className="text-2xl font-bold text-gray-900">EWS Workbook</h1>
              <Badge variant="secondary" className="capitalize">{project.projectType}</Badge>
              {isDirty && <Badge className="bg-amber-100 text-amber-800" variant="secondary">Unsaved changes</Badge>}
            </div>
            <p className="mt-1 text-sm text-gray-500">{project.projectName} · {project.client}</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input ref={fileInputRef} type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="hidden" onChange={handleUpload} />
          {canEdit && (
            <Button variant="outline" onClick={() => fileInputRef.current?.click()} className="gap-2">
              <Upload className="h-4 w-4" /> {workbook ? 'Replace workbook' : 'Upload EWS'}
            </Button>
          )}
          <Button variant="outline" onClick={handleDownload} disabled={!workbook} className="gap-2">
            <Download className="h-4 w-4" /> Export Excel
          </Button>
          {canEdit && (
            <Button onClick={handleSave} disabled={!workbook || !isDirty || isSaving} className="gap-2">
              <Save className="h-4 w-4" /> {isSaving ? 'Saving…' : 'Save workbook'}
            </Button>
          )}
        </div>
      </div>

      {project.projectType === 'proposal' && (
        <div className="flex flex-col gap-3 rounded-xl border border-blue-100 bg-blue-50/50 p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-sm font-medium text-gray-800">Proposal pipeline</span>
            <Select value={project.proposalStage} onValueChange={(value) => void handleProposalStageChange(value as ProposalStage)} disabled={!canEdit || isUpdatingStage}>
              <SelectTrigger className="w-40 bg-white"><SelectValue /></SelectTrigger>
              <SelectContent>
                {(['Draft', 'Design', 'Pricing', 'Review', 'Submitted', 'Negotiation', 'Won', 'Lost'] as ProposalStage[]).map((stage) => (
                  <SelectItem key={stage} value={stage}>{stage}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            {project.proposalStage === 'Won' ? <Badge className="bg-green-100 text-green-800" variant="secondary">Ready to convert</Badge> : null}
          </div>
          <Button onClick={handleConvertProposal} disabled={!canEdit || project.proposalStage !== 'Won' || isConverting} className="gap-2">
            <ArrowRightLeft className="h-4 w-4" />
            {isConverting ? 'Converting…' : 'Convert to project'}
          </Button>
        </div>
      )}

      {workbook && activeSheet ? (
        <div
          ref={worksheetContainerRef}
          className={isWorksheetFullscreen
            ? 'flex h-screen w-screen flex-col overflow-hidden bg-white'
            : 'overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm'}
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-200 px-4 py-3 text-sm">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-gray-600">
              <span className="inline-flex items-center gap-2 font-medium text-gray-900"><FileSpreadsheet className="h-4 w-4 text-green-700" />{fileName}</span>
              <span>{sheetNames.length} {sheetNames.length === 1 ? 'sheet' : 'sheets'}</span>
              <span>{productCount} Brand/Model lines</span>
              {ewsRecord?.revision ? <span>Revision {ewsRecord.revision}</span> : null}
              {ewsRecord?.updatedAt && <span>Saved {new Date(ewsRecord.updatedAt).toLocaleString()}{ewsRecord.updatedByName ? ` by ${ewsRecord.updatedByName}` : ''}</span>}
              {!canEdit && <Badge variant="secondary">Read only</Badge>}
            </div>
            <div className="flex flex-wrap items-center justify-end gap-1">
              {isWorksheetFullscreen && canEdit && (
                <Button onClick={handleSave} disabled={!isDirty || isSaving} size="sm" className="gap-1">
                  <Save className="h-4 w-4" /> {isSaving ? 'Saving…' : 'Save workbook'}
                </Button>
              )}
              {isWorksheetFullscreen && (
                <Button variant="outline" onClick={handleDownload} size="sm" className="gap-1">
                  <Download className="h-4 w-4" /> Export Excel
                </Button>
              )}
              <Button variant="ghost" size="sm" onClick={() => setVisibleRowsExtra((count) => Math.min(count + 25, 5_000 - activeSheetBounds.rows))} disabled={visibleRows >= 5_000} className="gap-1">
                <Plus className="h-4 w-4" /> Add 25 rows
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => void toggleWorksheetFullscreen()}
                aria-label={isWorksheetFullscreen ? 'Exit full screen worksheet' : 'Open worksheet in full screen'}
                className="gap-1"
              >
                {isWorksheetFullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
                {isWorksheetFullscreen ? 'Exit full screen' : 'Full screen'}
              </Button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 border-b border-gray-200 bg-slate-50 px-4 py-2">
            <div className="w-20 shrink-0">
              <Input aria-label="Selected cell" value={selectedCell} readOnly className="h-8 bg-white text-xs font-semibold" />
            </div>
            <span className="text-xs font-semibold text-gray-500">fx</span>
            <Input
              aria-label="Cell value or formula"
              value={formulaInput}
              onChange={(event) => setFormulaInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  commitFormulaInput();
                  gridRef.current?.focus();
                }
                if (event.key === 'Escape') {
                  setFormulaInput(getCellInputValue(activeSheet[selectedCell] as any));
                  gridRef.current?.focus();
                }
              }}
              disabled={!canEdit}
              className="h-8 min-w-[220px] flex-1 bg-white text-sm"
            />
            <span className="hidden text-xs text-gray-500 md:inline">Enter to save a cell · arrows to move · paste ranges from Excel</span>
          </div>

          <div
            ref={gridRef}
            tabIndex={0}
            role="grid"
            aria-label={`${fileName}, ${activeSheetName} worksheet`}
            onKeyDown={handleGridKeyDown}
            onPaste={handlePaste}
            onCopy={handleCopy}
            className={`${isWorksheetFullscreen ? 'min-h-0 flex-1' : 'max-h-[68vh]'} overflow-auto outline-none focus:ring-2 focus:ring-inset focus:ring-blue-300`}
          >
            <table className="border-separate border-spacing-0 text-xs" style={{ minWidth: 760 }}>
              <thead className="sticky top-0 z-20 bg-slate-100">
                <tr>
                  <th className="sticky left-0 z-30 h-8 w-12 min-w-12 border-b border-r border-gray-300 bg-slate-100 px-2 text-center font-medium text-gray-500">#</th>
                  {Array.from({ length: activeSheetBounds.columns }, (_, index) => {
                    const column = index + 1;
                    const widthPx = Math.min(320, Math.max(64, activeSheet['!cols']?.[index]?.wpx || (activeSheet['!cols']?.[index]?.width ? activeSheet['!cols']?.[index]?.width! * 7 : 120)));
                    return <th key={column} className="h-8 border-b border-r border-gray-300 bg-slate-100 px-2 text-center font-medium text-gray-600" style={{ width: widthPx, minWidth: widthPx }}>{getColumnLabel(column)}</th>;
                  })}
                </tr>
              </thead>
              <tbody>
                {Array.from({ length: visibleRows }, (_, rowIndex) => {
                  const rowNumber = rowIndex + 1;
                  const rowHeight = Math.min(90, Math.max(25, activeSheet['!rows']?.[rowIndex]?.hpx || 30));
                  return (
                    <tr key={rowNumber}>
                      <th className="sticky left-0 z-10 w-12 min-w-12 border-b border-r border-gray-300 bg-slate-50 px-2 text-center font-medium text-gray-500">{rowNumber}</th>
                      {Array.from({ length: activeSheetBounds.columns }, (_, columnIndex) => {
                        const columnNumber = columnIndex + 1;
                        const address = getAddress(rowNumber, columnNumber);
                        const merge = mergeLookup.get(address);
                        if (merge === null) return null;
                        const cell = activeSheet[address] as any;
                        const selected = selectedCell === address;
                        const columnWidth = Math.min(320, Math.max(64, activeSheet['!cols']?.[columnIndex]?.wpx || 120));
                        const rowSpan = typeof merge === 'object' ? Math.min(merge.rowSpan, visibleRows - rowIndex) : 1;
                        const colSpan = typeof merge === 'object' ? Math.min(merge.colSpan, activeSheetBounds.columns - columnIndex) : 1;
                        return (
                          <td key={address} rowSpan={rowSpan} colSpan={colSpan} className="border-b border-r border-gray-200 p-0 align-middle" style={{ minWidth: columnWidth, height: rowHeight }}>
                            {isEditingCell && selected ? (
                              <input
                                autoFocus
                                value={cellDraft}
                                onChange={(event) => setCellDraft(event.target.value)}
                                onBlur={() => {
                                  if (ignoreNextCellBlurRef.current) {
                                    ignoreNextCellBlurRef.current = false;
                                    return;
                                  }
                                  markCellEdited(activeSheetName, address, cellDraft);
                                  setIsEditingCell(false);
                                }}
                                onKeyDown={(event) => {
                                  if (event.key === 'Enter') {
                                    event.preventDefault();
                                    ignoreNextCellBlurRef.current = true;
                                    markCellEdited(activeSheetName, address, cellDraft);
                                    setIsEditingCell(false);
                                    gridRef.current?.focus();
                                  }
                                  if (event.key === 'Escape') {
                                    ignoreNextCellBlurRef.current = true;
                                    setIsEditingCell(false);
                                    gridRef.current?.focus();
                                  }
                                }}
                                className="h-full min-h-7 w-full border-2 border-blue-600 bg-white px-2 text-xs text-gray-900 outline-none"
                                aria-label={`Edit ${address}`}
                              />
                            ) : (
                              <button
                                id={`ews-cell-${address}`}
                                data-address={address}
                                type="button"
                                role="gridcell"
                                aria-selected={selected}
                                aria-label={`${address}${getCellDisplayValue(cell) ? `, ${getCellDisplayValue(cell)}` : ', blank'}`}
                                onClick={() => setSelectedCell(address)}
                                onDoubleClick={() => { setSelectedCell(address); beginCellEdit(undefined, address); }}
                                className="block h-full min-h-7 w-full overflow-hidden whitespace-nowrap px-2 text-left text-gray-800"
                                style={{
                                  ...getCellStyle(cell),
                                  height: rowHeight,
                                  boxShadow: selected ? 'inset 0 0 0 2px #2563eb' : undefined,
                                }}
                                title={getCellDisplayValue(cell)}
                              >
                                {getCellDisplayValue(cell)}
                              </button>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="flex flex-wrap gap-1 border-t border-gray-200 bg-slate-50 px-3 py-2">
            {sheetNames.map((sheetName) => (
              <button
                key={sheetName}
                type="button"
                onClick={() => { setActiveSheetName(sheetName); setSelectedCell('A1'); setVisibleRowsExtra(0); setIsEditingCell(false); }}
                className={`rounded-t-md border px-3 py-2 text-xs font-medium transition-colors ${activeSheetName === sheetName ? 'border-blue-200 border-b-white bg-white text-blue-700' : 'border-transparent text-gray-600 hover:bg-gray-100'}`}
              >
                {sheetName}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div className="rounded-xl border border-dashed border-gray-300 bg-white px-6 py-14 text-center shadow-sm">
          <FileSpreadsheet className="mx-auto h-12 w-12 text-green-700" />
          <h2 className="mt-4 text-lg font-semibold text-gray-900">Attach an EWS workbook</h2>
          <p className="mx-auto mt-2 max-w-xl text-sm text-gray-500">
            Upload an .xlsx file to open its worksheets in the editable grid. Cells, formulas, merged ranges, and workbook formatting are kept when you export.
          </p>
          {canEdit ? (
            <Button className="mt-5 gap-2" onClick={() => fileInputRef.current?.click()}>
              <Upload className="h-4 w-4" /> Upload EWS workbook
            </Button>
          ) : (
            <p className="mt-5 text-sm text-gray-500">You have view-only access to this project.</p>
          )}
        </div>
      )}

      <section className="rounded-xl border bg-white p-5 shadow-sm">
        <div className="flex items-center gap-2">
          <History className="h-4 w-4 text-blue-700" />
          <h2 className="font-semibold text-gray-900">Project activity</h2>
          <span className="text-xs text-gray-500">{activityEvents.length} recorded events</span>
        </div>
        {activityEvents.length ? (
          <div className="mt-4 divide-y">
            {activityEvents.slice(0, 6).map((event) => (
              <div key={event.id} className="flex flex-col gap-1 py-3 sm:flex-row sm:items-start sm:justify-between">
                <div>
                  <p className="text-sm text-gray-800">{event.detail}</p>
                  <p className="mt-1 text-xs text-gray-500">{event.actorName || 'User'} · {event.action.replaceAll('_', ' ')}</p>
                </div>
                <time className="shrink-0 text-xs text-gray-500">{new Date(event.createdAt).toLocaleString()}</time>
              </div>
            ))}
          </div>
        ) : (
          <p className="mt-3 text-sm text-gray-500">EWS saves, proposal stage changes and project conversion will appear here.</p>
        )}
      </section>
    </div>
  );
}
