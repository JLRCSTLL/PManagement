import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  FolderOpen,
  ListTodo,
  Shield,
  TrendingUp,
  Users,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Link } from 'react-router';
import { toast } from 'sonner';
import { BrandModelCharts } from '../components/BrandModelCharts';
import { useAuth } from '../contexts/AuthContext';
import { apiClient } from '../lib/api';
import { aggregatePortfolioProducts, normalizeProductKey, type PortfolioProduct } from '../lib/brandModelPortfolio';
import type { DashboardStats, Project } from '../types';
import { Card, CardContent, CardHeader, CardTitle } from '../components/ui/card';

const COLORS = ['#2563eb', '#16a34a', '#f59e0b', '#dc2626', '#0f766e', '#4f46e5'];
const currencyFormat = new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP', maximumFractionDigits: 0 });
const compactCurrencyFormat = new Intl.NumberFormat('en-PH', {
  style: 'currency',
  currency: 'PHP',
  notation: 'compact',
  maximumFractionDigits: 1,
});

function fullMonthsSince(dateValue: string): number {
  const date = new Date(dateValue);
  if (!Number.isFinite(date.getTime())) return 0;
  const now = new Date();
  let months = (now.getFullYear() - date.getFullYear()) * 12 + now.getMonth() - date.getMonth();
  const lastDayOfCurrentMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const anniversaryDay = Math.min(date.getDate(), lastDayOfCurrentMonth);
  if (now.getDate() < anniversaryDay) months -= 1;
  return Math.max(0, months);
}

function managerNameParts(name: string): string[] {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

function middleNamesAreVariants(left: string, right: string): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  if (left.length === 1 && right.startsWith(left)) return true;
  if (right.length === 1 && left.startsWith(right)) return true;
  if (Math.abs(left.length - right.length) > 1) return false;

  let leftIndex = 0;
  let rightIndex = 0;
  let edits = 0;
  while (leftIndex < left.length && rightIndex < right.length) {
    if (left[leftIndex] === right[rightIndex]) {
      leftIndex += 1;
      rightIndex += 1;
      continue;
    }
    edits += 1;
    if (edits > 1) return false;
    if (left.length > right.length) leftIndex += 1;
    else if (right.length > left.length) rightIndex += 1;
    else {
      leftIndex += 1;
      rightIndex += 1;
    }
  }
  if (leftIndex < left.length || rightIndex < right.length) edits += 1;
  return edits <= 1;
}

function areSameAccountManager(left: string, right: string): boolean {
  const leftParts = managerNameParts(left);
  const rightParts = managerNameParts(right);
  if (leftParts.join(' ') === rightParts.join(' ')) return true;
  if (leftParts.length < 2 || rightParts.length < 2) return false;
  if (leftParts[0] !== rightParts[0] || leftParts.at(-1) !== rightParts.at(-1)) return false;

  const leftMiddle = leftParts.slice(1, -1).join('');
  const rightMiddle = rightParts.slice(1, -1).join('');
  return middleNamesAreVariants(leftMiddle, rightMiddle);
}

function preferredManagerName(current: string, candidate: string): string {
  const currentParts = managerNameParts(current);
  const candidateParts = managerNameParts(candidate);
  if (candidateParts.length > currentParts.length || candidate.trim().length > current.trim().length) return candidate.trim();
  return current;
}

export function DashboardPage() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';

  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [brandProducts, setBrandProducts] = useState<PortfolioProduct[]>([]);
  const [isLoadingBrandProducts, setIsLoadingBrandProducts] = useState(true);
  const [brandProductsError, setBrandProductsError] = useState('');
  const [salesProjects, setSalesProjects] = useState<Project[]>([]);
  const [isLoadingSalesProjects, setIsLoadingSalesProjects] = useState(true);
  const [salesProjectsError, setSalesProjectsError] = useState('');

  useEffect(() => {
    loadStats();
    loadBrandProducts();
    loadSalesProjects();
  }, []);

  async function loadStats() {
    try {
      const { stats } = await apiClient.getDashboardStats();
      setStats(stats);
    } catch (error) {
      console.error('Failed to load dashboard stats:', error);
    } finally {
      setIsLoading(false);
    }
  }

  async function loadBrandProducts() {
    try {
      const response = await apiClient.getBrandModels();
      setBrandProducts(aggregatePortfolioProducts(response.products || []));
    } catch (error) {
      console.error('Failed to load product portfolio for dashboard:', error);
      setBrandProductsError('Product portfolio charts could not be loaded.');
    } finally {
      setIsLoadingBrandProducts(false);
    }
  }

  async function loadSalesProjects() {
    try {
      const response = await apiClient.getProjects();
      setSalesProjects((response.projects || []) as Project[]);
    } catch (error) {
      console.error('Failed to load project sales for dashboard:', error);
      setSalesProjectsError('Sales performance data could not be loaded.');
    } finally {
      setIsLoadingSalesProjects(false);
    }
  }

  const taskStatusData = useMemo(
    () => Object.entries(stats?.tasksByStatus || {}).map(([name, value]) => ({ name, value })),
    [stats],
  );
  const taskPriorityData = useMemo(
    () => Object.entries(stats?.tasksByPriority || {}).map(([name, value]) => ({ name, value })),
    [stats],
  );
  const projectStatusData = useMemo(
    () => Object.entries(stats?.projectsByStatus || {}).map(([name, value]) => ({ name, value })),
    [stats],
  );
  const projectsByManagerData = useMemo(
    () => {
      const groups: { name: string; value: number }[] = [];
      for (const [rawName, value] of Object.entries(stats?.projectsByAccountManager || {})) {
        const name = rawName.trim() || 'Unassigned';
        const existing = groups.find((group) => areSameAccountManager(group.name, name));
        if (existing) {
          existing.value += value;
          existing.name = preferredManagerName(existing.name, name);
        } else {
          groups.push({ name, value });
        }
      }
      return groups.sort((left, right) => right.value - left.value || left.name.localeCompare(right.name));
    },
    [stats],
  );
  const portfolioBrandCount = useMemo(
    () => new Set(brandProducts.map((product) => normalizeProductKey(product.brand)).filter(Boolean)).size,
    [brandProducts],
  );
  const portfolioModelCount = useMemo(
    () => new Set(brandProducts.map((product) => `${normalizeProductKey(product.brand)}|${normalizeProductKey(product.model)}`)).size,
    [brandProducts],
  );
  const soldProductCount = useMemo(() => brandProducts.filter((product) => product.sourceType === 'Sold').length, [brandProducts]);
  const proposedProductCount = useMemo(() => brandProducts.filter((product) => product.sourceType === 'Proposed').length, [brandProducts]);
  const proposalReminders = useMemo(
    () => salesProjects
      .filter((project) => project.projectType === 'proposal' && project.proposalStage !== 'Won' && project.proposalStage !== 'Lost')
      .map((project) => ({
        project,
        unchangedMonths: fullMonthsSince(project.updatedAt || project.createdAt),
      }))
      .filter((entry) => entry.unchangedMonths >= 1)
      .sort((left, right) => right.unchangedMonths - left.unchangedMonths || left.project.projectName.localeCompare(right.project.projectName)),
    [salesProjects],
  );

  useEffect(() => {
    if (isLoadingSalesProjects || !user?.id || proposalReminders.length === 0) return;
    try {
      const newlyDue = proposalReminders.filter(({ project, unchangedMonths }) => {
        const lastChangedAt = project.updatedAt || project.createdAt;
        const reminderKey = `proposal-monthly-reminder:${user.id}:${project.id}:${lastChangedAt}:${unchangedMonths}`;
        return window.localStorage.getItem(reminderKey) !== 'shown';
      });
      if (!newlyDue.length) return;

      for (const { project, unchangedMonths } of newlyDue) {
        const lastChangedAt = project.updatedAt || project.createdAt;
        const reminderKey = `proposal-monthly-reminder:${user.id}:${project.id}:${lastChangedAt}:${unchangedMonths}`;
        window.localStorage.setItem(reminderKey, 'shown');
      }
      toast.warning(`${newlyDue.length} proposal${newlyDue.length === 1 ? '' : 's'} need follow-up`, {
        description: 'Still unchanged after a month. Review the monthly proposal reminder on your dashboard.',
        duration: 10000,
      });
    } catch {
      // The dashboard reminder list remains available when browser storage is disabled.
    }
  }, [isLoadingSalesProjects, proposalReminders, user?.id]);
  const soldProjects = useMemo(
    () => salesProjects.filter((project) => project.projectType === 'project' && project.status !== 'Cancelled'),
    [salesProjects],
  );
  const totalSalesValue = useMemo(
    () => soldProjects.reduce((sum, project) => sum + (Number.isFinite(project.amount) ? project.amount : 0), 0),
    [soldProjects],
  );
  const topSalesByManager = useMemo(() => {
    const totals: { name: string; amount: number; projects: number }[] = [];
    for (const project of soldProjects) {
      const name = project.accountManager.trim() || 'Unassigned';
      const current = totals.find((manager) => areSameAccountManager(manager.name, name));
      if (!current) {
        totals.push({ name, amount: Number.isFinite(project.amount) ? project.amount : 0, projects: 1 });
        continue;
      }
      current.amount += Number.isFinite(project.amount) ? project.amount : 0;
      current.projects += 1;
      current.name = preferredManagerName(current.name, name);
    }
    return totals
      .sort((left, right) => right.amount - left.amount || left.name.localeCompare(right.name))
      .slice(0, 8);
  }, [soldProjects]);

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-full">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600" />
      </div>
    );
  }

  if (!stats) {
    return (
      <div className="text-center py-12">
        <p className="text-gray-500">Failed to load dashboard data</p>
      </div>
    );
  }

  const statCards = isAdmin
    ? [
        {
          title: 'Total Users',
          value: stats.totalUsers || 0,
          icon: Users,
          color: 'text-slate-700',
          bgColor: 'bg-slate-100',
        },
        {
          title: 'Total Projects',
          value: stats.totalProjects,
          icon: FolderOpen,
          color: 'text-blue-700',
          bgColor: 'bg-blue-100',
        },
        {
          title: 'Total Tasks',
          value: stats.totalTasks,
          icon: ListTodo,
          color: 'text-indigo-700',
          bgColor: 'bg-indigo-100',
        },
        {
          title: 'In Progress',
          value: stats.inProgressTasks,
          icon: TrendingUp,
          color: 'text-orange-700',
          bgColor: 'bg-orange-100',
        },
        {
          title: 'Completed',
          value: stats.completedTasks,
          icon: CheckCircle2,
          color: 'text-green-700',
          bgColor: 'bg-green-100',
        },
        {
          title: 'Overdue Tasks',
          value: stats.overdueTasks,
          icon: AlertCircle,
          color: 'text-red-700',
          bgColor: 'bg-red-100',
        },
      ]
    : [
        {
          title: 'Visible Projects',
          value: stats.totalProjects,
          icon: FolderOpen,
          color: 'text-blue-700',
          bgColor: 'bg-blue-100',
        },
        {
          title: 'Visible Tasks',
          value: stats.totalTasks,
          icon: ListTodo,
          color: 'text-indigo-700',
          bgColor: 'bg-indigo-100',
        },
        {
          title: 'Assigned Projects',
          value: stats.assignedProjects || 0,
          icon: Shield,
          color: 'text-cyan-700',
          bgColor: 'bg-cyan-100',
        },
        {
          title: 'Assigned Tasks',
          value: stats.assignedTasks || 0,
          icon: Clock,
          color: 'text-amber-700',
          bgColor: 'bg-amber-100',
        },
        {
          title: 'In Progress (Mine)',
          value: stats.inProgressAssignedTasks || 0,
          icon: TrendingUp,
          color: 'text-orange-700',
          bgColor: 'bg-orange-100',
        },
        {
          title: 'Overdue Tasks',
          value: stats.overdueTasks,
          icon: AlertCircle,
          color: 'text-red-700',
          bgColor: 'bg-red-100',
        },
      ];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-bold text-gray-900">Dashboard</h1>
        <p className="text-gray-500 mt-1">
          {isAdmin ? 'Admin visibility and access overview' : 'Your visible projects and assigned work'}
        </p>
      </div>

      {proposalReminders.length > 0 && (
        <section className="rounded-xl border border-amber-300 bg-amber-50 p-4 shadow-sm" role="status" aria-live="polite">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="font-semibold text-amber-950">Monthly proposal follow-up</h2>
              <p className="mt-1 text-sm text-amber-900">
                {proposalReminders.length} {proposalReminders.length === 1 ? 'proposal has' : 'proposals have'} had no updates for at least a month. The reminder repeats monthly while they remain unchanged.
              </p>
            </div>
            <Link to="/projects" className="text-sm font-semibold text-amber-950 underline underline-offset-2">Review proposals</Link>
          </div>
          <div className="mt-3 max-h-64 divide-y divide-amber-200 overflow-y-auto rounded-lg border border-amber-200 bg-white/70">
            {proposalReminders.map(({ project, unchangedMonths }) => (
              <div key={project.id} className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5">
                <div className="min-w-0">
                  <p className="break-words text-sm font-medium text-gray-900">{project.projectName}</p>
                  <p className="text-xs text-gray-600">{project.client} · {project.proposalStage}</p>
                </div>
                <span className="shrink-0 rounded-full bg-amber-100 px-2.5 py-1 text-xs font-medium text-amber-900">
                  {unchangedMonths} {unchangedMonths === 1 ? 'month' : 'months'} unchanged
                </span>
              </div>
            ))}
          </div>
        </section>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {statCards.map((card) => {
          const Icon = card.icon;
          return (
            <Card key={card.title}>
              <CardContent className="p-6">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-sm font-medium text-gray-600">{card.title}</p>
                    <p className="text-3xl font-bold text-gray-900 mt-2">{card.value}</p>
                  </div>
                  <div className={`${card.bgColor} p-3 rounded-lg`}>
                    <Icon className={`w-6 h-6 ${card.color}`} />
                  </div>
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>

      <div className={`grid grid-cols-1 ${isAdmin ? 'xl:grid-cols-2' : 'lg:grid-cols-2'} gap-6`}>
        <Card>
          <CardHeader>
            <CardTitle>Tasks by Status</CardTitle>
          </CardHeader>
          <CardContent>
            <ResponsiveContainer width="100%" height={300}>
              <BarChart data={taskStatusData}>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis dataKey="name" />
                <YAxis />
                <Tooltip />
                <Bar dataKey="value" fill="#2563eb" name="Tasks" />
              </BarChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Tasks by Priority</CardTitle>
          </CardHeader>
          <CardContent>
            <ResponsiveContainer width="100%" height={300}>
              <PieChart>
                <Pie
                  data={taskPriorityData}
                  cx="50%"
                  cy="50%"
                  outerRadius={90}
                  dataKey="value"
                  nameKey="name"
                  label
                >
                  {taskPriorityData.map((entry, index) => (
                    <Cell key={`priority-${entry.name}`} fill={COLORS[index % COLORS.length]} />
                  ))}
                </Pie>
                <Tooltip />
              </PieChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Projects by Status</CardTitle>
          </CardHeader>
          <CardContent>
            <ResponsiveContainer width="100%" height={300}>
              <BarChart data={projectStatusData}>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis dataKey="name" />
                <YAxis />
                <Tooltip />
                <Bar dataKey="value" fill="#0f766e" name="Projects" />
              </BarChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>

        {isAdmin && (
          <Card>
            <CardHeader>
              <CardTitle>Projects by Account Manager</CardTitle>
            </CardHeader>
            <CardContent>
              <ResponsiveContainer width="100%" height={300}>
                <BarChart data={projectsByManagerData}>
                  <CartesianGrid strokeDasharray="3 3" />
                  <XAxis dataKey="name" />
                  <YAxis />
                  <Tooltip />
                  <Bar dataKey="value" fill="#334155" name="Projects" />
                </BarChart>
              </ResponsiveContainer>
            </CardContent>
          </Card>
        )}
      </div>

      <section className="space-y-4">
        <div>
          <h2 className="text-xl font-semibold text-gray-900">Sales Performance</h2>
          <p className="mt-1 text-sm text-gray-500">Non-cancelled project value by account manager; proposal amounts are excluded and minor name variants are combined</p>
        </div>

        <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
          <Card className="xl:col-span-2">
            <CardHeader>
              <CardTitle>Top Sales by Account Manager</CardTitle>
            </CardHeader>
            <CardContent>
              {isLoadingSalesProjects ? (
                <div className="flex h-[320px] items-center justify-center text-sm text-gray-500">Loading sales chart…</div>
              ) : salesProjectsError ? (
                <div className="flex h-[320px] items-center justify-center text-sm text-red-600">{salesProjectsError}</div>
              ) : topSalesByManager.length ? (
                <ResponsiveContainer width="100%" height={320}>
                  <BarChart data={topSalesByManager} layout="vertical" margin={{ top: 4, right: 20, bottom: 4, left: 8 }}>
                    <CartesianGrid strokeDasharray="3 3" horizontal={false} />
                    <XAxis type="number" tickFormatter={(value) => compactCurrencyFormat.format(Number(value))} />
                    <YAxis type="category" dataKey="name" width={150} tick={{ fontSize: 11 }} />
                    <Tooltip formatter={(value) => [currencyFormat.format(Number(value)), 'Project sales']} />
                    <Bar dataKey="amount" fill="#2563eb" radius={[0, 4, 4, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              ) : (
                <div className="flex h-[320px] items-center justify-center text-sm text-gray-500">No project sales recorded yet.</div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Sales at a Glance</CardTitle>
            </CardHeader>
            <CardContent className="space-y-5">
              <div>
                <p className="text-sm text-gray-500">Project sales value</p>
                <p className="mt-1 text-2xl font-semibold text-gray-900">{currencyFormat.format(totalSalesValue)}</p>
              </div>
              <div>
                <p className="text-sm text-gray-500">Non-cancelled projects</p>
                <p className="mt-1 text-2xl font-semibold text-gray-900">{soldProjects.length.toLocaleString()}</p>
              </div>
              <div>
                <p className="text-sm text-gray-500">Top account manager</p>
                <p className="mt-1 font-semibold text-gray-900">{topSalesByManager[0]?.name || '—'}</p>
                {topSalesByManager[0] && <p className="text-sm text-gray-500">{currencyFormat.format(topSalesByManager[0].amount)} in project sales</p>}
              </div>
            </CardContent>
          </Card>
        </div>
      </section>

      <section className="space-y-4">
        <div>
          <h2 className="text-xl font-semibold text-gray-900">Brand &amp; Model Portfolio</h2>
          <p className="mt-1 text-sm text-gray-500">Product and quantity insights across your visible projects and proposals</p>
        </div>

        <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
          <Card>
            <CardContent className="p-4">
              <p className="text-sm text-gray-500">Portfolio entries</p>
              <p className="mt-1 text-2xl font-semibold text-gray-900">{brandProducts.length.toLocaleString()}</p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4">
              <p className="text-sm text-gray-500">Brands</p>
              <p className="mt-1 text-2xl font-semibold text-gray-900">{portfolioBrandCount.toLocaleString()}</p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4">
              <p className="text-sm text-gray-500">Unique brand / models</p>
              <p className="mt-1 text-2xl font-semibold text-gray-900">{portfolioModelCount.toLocaleString()}</p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4">
              <p className="text-sm text-gray-500">Sold / proposed entries</p>
              <p className="mt-1 text-2xl font-semibold text-gray-900">
                {soldProductCount.toLocaleString()} <span className="text-base font-normal text-gray-400">/</span> {proposedProductCount.toLocaleString()}
              </p>
            </CardContent>
          </Card>
        </div>

        {brandProductsError && <p className="text-sm text-red-600">{brandProductsError}</p>}
        <BrandModelCharts products={brandProducts} isLoading={isLoadingBrandProducts} />
      </section>
    </div>
  );
}
