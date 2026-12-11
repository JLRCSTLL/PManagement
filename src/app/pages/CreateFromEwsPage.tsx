import { ChangeEvent, FormEvent, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { ArrowLeft, ArrowRight, Check, Clock3, FileSpreadsheet, FileUp, History, LoaderCircle, ShieldCheck } from 'lucide-react';
import { toast } from 'sonner';
import { useAuth } from '../contexts/AuthContext';
import { apiClient } from '../lib/api';
import {
  extractEwsProducts,
  loadStandardEwsTemplate,
  MAX_EWS_FILE_BYTES,
  readEwsWorkbook,
  workbookToBase64,
} from '../lib/ewsWorkbook';
import type { ProposalStage, ProjectType } from '../types';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Label } from '../components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../components/ui/select';

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const proposalStages: ProposalStage[] = ['Draft', 'Design', 'Pricing', 'Review', 'Submitted', 'Negotiation', 'Won', 'Lost'];

interface UploadedWorkbook {
  fileName: string;
  bytes: Uint8Array;
  sheetCount: number;
  productCount: number;
}

export function CreateFromEwsPage() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [projectName, setProjectName] = useState('');
  const [client, setClient] = useState('');
  const [projectType, setProjectType] = useState<ProjectType>('proposal');
  const [proposalStage, setProposalStage] = useState<ProposalStage>('Draft');
  const [accountManager, setAccountManager] = useState(user?.name || user?.email || '');
  const [team, setTeam] = useState(user?.team || 'AV');
  const [amount, setAmount] = useState('0');
  const [targetEndDate, setTargetEndDate] = useState('');
  const [uploadedWorkbook, setUploadedWorkbook] = useState<UploadedWorkbook | null>(null);
  const [isCreating, setIsCreating] = useState(false);

  async function handleWorkbookUpload(event: ChangeEvent<HTMLInputElement>) {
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
      const workbook = readEwsWorkbook(bytes);
      setUploadedWorkbook({
        fileName: file.name,
        bytes,
        sheetCount: workbook.SheetNames.length,
        productCount: extractEwsProducts(workbook).length,
      });
    } catch (error: any) {
      toast.error(error.message || 'Could not read this Excel workbook.');
    }
  }

  async function downloadStandardTemplate() {
    try {
      const blob = new Blob([await loadStandardEwsTemplate()], { type: XLSX_MIME });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'DAV_EWS_Standard.xlsx';
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error: any) {
      toast.error(error.message || 'Could not load the DAV standard EWS template.');
    }
  }

  async function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!user) return;
    setIsCreating(true);
    try {
      const bytes = uploadedWorkbook?.bytes || await loadStandardEwsTemplate();
      const workbook = readEwsWorkbook(bytes);
      const filename = uploadedWorkbook?.fileName || 'DAV_EWS_Standard.xlsx';
      const numericAmount = Number(amount);
      const response = await apiClient.createProjectWithEws({
        projectName: projectName.trim(),
        client: client.trim(),
        projectType,
        proposalStage: projectType === 'proposal' ? proposalStage : 'Draft',
        description: '',
        driveLink: '',
        purchaseOrderNo: '',
        salesType: '',
        projectMonth: '',
        accountManager: accountManager.trim(),
        techAssignedIds: [],
        visibleTeams: team.trim() ? [team.trim()] : [],
        team: team.trim(),
        amount: Number.isFinite(numericAmount) ? Math.max(0, numericAmount) : 0,
        startDate: '',
        targetEndDate,
        priority: 'Medium',
        status: 'Not Started',
        riskLevel: 'Low',
        progress: 0,
        referenceLinks: [],
        notes: [],
      }, {
        fileName: filename,
        mimeType: XLSX_MIME,
        fileBase64: workbookToBase64(bytes),
        products: extractEwsProducts(workbook),
      });
      toast.success('EWS and project tracking created together.');
      navigate(`/projects/${response.project.id}/ews`);
    } catch (error: any) {
      toast.error(error.message || 'Could not create the project and EWS.');
    } finally {
      setIsCreating(false);
    }
  }

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <Button variant="ghost" onClick={() => navigate('/projects')} className="-ml-3 h-8 gap-2 px-3">
        <ArrowLeft className="h-4 w-4" /> Back to Projects
      </Button>

      <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
        <div>
          <div className="mb-2 flex items-center gap-2">
            <Badge variant="secondary" className="bg-blue-50 text-blue-700">DAV opportunity workflow</Badge>
            <span className="text-xs text-gray-500">EWS → proposal → project</span>
          </div>
          <h1 className="text-3xl font-bold text-gray-900">Start with an EWS</h1>
          <p className="mt-1 max-w-2xl text-gray-500">Create the workbook and its proposal or project record together. The workbook, brand lines, stage and activity stay connected.</p>
        </div>
        <Button type="button" variant="outline" onClick={() => void downloadStandardTemplate()} className="gap-2">
          <FileSpreadsheet className="h-4 w-4" /> Download standard EWS
        </Button>
      </div>

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_320px]">
        <form onSubmit={handleCreate} className="space-y-5 rounded-xl border bg-white p-5 shadow-sm md:p-7">
          <div className="flex items-center gap-3 border-b pb-4">
            <div className="flex h-8 w-8 items-center justify-center rounded-full bg-blue-600 text-sm font-semibold text-white">1</div>
            <div>
              <h2 className="font-semibold text-gray-900">Opportunity details</h2>
              <p className="text-sm text-gray-500">Name the opportunity and choose its tracking type.</p>
            </div>
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            <div className="space-y-2 md:col-span-2">
              <Label htmlFor="opportunityName">Project / proposal name *</Label>
              <Input id="opportunityName" value={projectName} onChange={(event) => setProjectName(event.target.value)} required maxLength={200} placeholder="e.g. Main conference room upgrade" />
            </div>
            <div className="space-y-2">
              <Label htmlFor="clientName">Client / account *</Label>
              <Input id="clientName" value={client} onChange={(event) => setClient(event.target.value)} required maxLength={200} placeholder="Client name" />
            </div>
            <div className="space-y-2">
              <Label>Record type *</Label>
              <Select value={projectType} onValueChange={(value) => setProjectType(value as ProjectType)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="proposal">Proposal</SelectItem>
                  <SelectItem value="project">Project</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {projectType === 'proposal' && (
              <div className="space-y-2">
                <Label>Proposal stage</Label>
                <Select value={proposalStage} onValueChange={(value) => setProposalStage(value as ProposalStage)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>{proposalStages.map((stage) => <SelectItem key={stage} value={stage}>{stage}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            )}
            <div className="space-y-2">
              <Label htmlFor="accountManager">Account manager *</Label>
              <Input id="accountManager" value={accountManager} onChange={(event) => setAccountManager(event.target.value)} required maxLength={160} placeholder="Owner" />
            </div>
            <div className="space-y-2">
              <Label htmlFor="team">Team / department</Label>
              <Input id="team" value={team} onChange={(event) => setTeam(event.target.value)} maxLength={120} placeholder="AV" />
            </div>
            <div className="space-y-2">
              <Label htmlFor="estimate">Initial estimate</Label>
              <Input id="estimate" type="number" min="0" step="0.01" value={amount} onChange={(event) => setAmount(event.target.value)} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="targetEndDate">Target date</Label>
              <Input id="targetEndDate" type="date" value={targetEndDate} onChange={(event) => setTargetEndDate(event.target.value)} />
            </div>
          </div>

          <div className="flex items-center gap-3 border-b pb-4 pt-2">
            <div className="flex h-8 w-8 items-center justify-center rounded-full bg-blue-600 text-sm font-semibold text-white">2</div>
            <div>
              <h2 className="font-semibold text-gray-900">Choose the EWS workbook</h2>
              <p className="text-sm text-gray-500">Start from a clean editable template or attach an existing .xlsx.</p>
            </div>
          </div>

          <div className="grid gap-3 md:grid-cols-2">
            <button
              type="button"
              onClick={() => setUploadedWorkbook(null)}
              className={`rounded-lg border p-4 text-left transition-colors ${uploadedWorkbook ? 'border-gray-200 hover:border-gray-300' : 'border-blue-500 bg-blue-50/60 ring-1 ring-blue-500'}`}
            >
              <div className="flex items-start justify-between gap-3">
                <FileSpreadsheet className="h-5 w-5 text-green-700" />
                {!uploadedWorkbook && <Check className="h-4 w-4 text-blue-700" />}
              </div>
              <p className="mt-3 font-medium text-gray-900">DAV standard EWS workbook</p>
              <p className="mt-1 text-sm text-gray-500">Uses the five visible standard sheets with their original formulas and formatting. Hidden tabs are omitted.</p>
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className={`rounded-lg border p-4 text-left transition-colors ${uploadedWorkbook ? 'border-blue-500 bg-blue-50/60 ring-1 ring-blue-500' : 'border-gray-200 hover:border-gray-300'}`}
            >
              <div className="flex items-start justify-between gap-3">
                <FileUp className="h-5 w-5 text-blue-700" />
                {uploadedWorkbook && <Check className="h-4 w-4 text-blue-700" />}
              </div>
              <p className="mt-3 font-medium text-gray-900">Use an existing EWS</p>
              <p className="mt-1 text-sm text-gray-500">Upload an .xlsx workbook up to 4 MB. You can keep editing it in DAV.</p>
            </button>
          </div>
          <input ref={fileInputRef} type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="hidden" onChange={handleWorkbookUpload} />

          {uploadedWorkbook ? (
            <div className="flex flex-col gap-3 rounded-lg border border-green-200 bg-green-50 p-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex min-w-0 items-center gap-3">
                <FileSpreadsheet className="h-5 w-5 shrink-0 text-green-700" />
                <div className="min-w-0">
                  <p className="truncate font-medium text-gray-900">{uploadedWorkbook.fileName}</p>
                  <p className="text-sm text-gray-600">{uploadedWorkbook.sheetCount} sheets · {uploadedWorkbook.productCount} recognized brand/model lines</p>
                </div>
              </div>
              <Button type="button" variant="outline" size="sm" onClick={() => setUploadedWorkbook(null)}>Use blank template</Button>
            </div>
          ) : (
            <div className="flex items-center gap-2 rounded-lg bg-slate-50 p-3 text-sm text-gray-600">
              <ShieldCheck className="h-4 w-4 shrink-0 text-green-700" />
              The team standard workbook is used as provided. Its visible sample entries are retained, and hidden worksheets are omitted.
            </div>
          )}

          <div className="flex flex-col-reverse gap-3 border-t pt-5 sm:flex-row sm:justify-between">
            <Button type="button" variant="outline" onClick={() => navigate('/projects')}>Cancel</Button>
            <Button type="submit" disabled={isCreating} className="gap-2">
              {isCreating ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <ArrowRight className="h-4 w-4" />}
              {isCreating ? 'Creating linked records…' : 'Create and open EWS'}
            </Button>
          </div>
        </form>

        <aside className="space-y-4">
          <div className="rounded-xl border bg-white p-5 shadow-sm">
            <div className="flex items-center gap-2 text-sm font-semibold text-gray-900">
              <History className="h-4 w-4 text-blue-700" /> Connected tracking
            </div>
            <div className="mt-5 space-y-4">
              {[
                ['EWS revisions', 'Saved workbook versions are numbered and timestamped.'],
                ['Brand & model', 'Recognized equipment lines appear in the portfolio automatically.'],
                ['Proposal pipeline', 'Track Draft through Negotiation, then convert a Won proposal.'],
                ['Activity history', 'Creation, EWS saves and conversion stay in one timeline.'],
              ].map(([title, description], index) => (
                <div key={title} className="flex gap-3">
                  <div className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-blue-50 text-xs font-semibold text-blue-700">{index + 1}</div>
                  <div>
                    <p className="text-sm font-medium text-gray-900">{title}</p>
                    <p className="mt-0.5 text-xs leading-relaxed text-gray-500">{description}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-5">
            <div className="flex items-center gap-2 text-sm font-semibold text-gray-900"><Clock3 className="h-4 w-4 text-slate-600" /> Opportunity path</div>
            <div className="mt-4 flex flex-wrap items-center gap-2 text-xs">
              <Badge variant="secondary">EWS</Badge><ArrowRight className="h-3 w-3 text-gray-400" />
              <Badge variant="secondary">Proposal</Badge><ArrowRight className="h-3 w-3 text-gray-400" />
              <Badge className="bg-green-100 text-green-800" variant="secondary">Won → Project</Badge>
            </div>
            <p className="mt-3 text-xs leading-relaxed text-gray-500">Conversion keeps the same record, workbook, product lines and activity history linked.</p>
          </div>
        </aside>
      </div>
    </div>
  );
}
