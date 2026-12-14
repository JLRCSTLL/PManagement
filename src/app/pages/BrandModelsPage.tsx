import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { ArrowUpRight, PackageSearch, RefreshCw, Search } from 'lucide-react';
import { toast } from 'sonner';
import { Bar, BarChart, CartesianGrid, Cell, Legend, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { apiClient, BrandModelRecord } from '../lib/api';
import { filterMirroredEwsProducts } from '../lib/ewsWorkbook';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../components/ui/select';

const quantityFormat = new Intl.NumberFormat('en-PH', { maximumFractionDigits: 2 });
const chartColors = ['#2563eb', '#16a34a', '#f59e0b', '#0f766e', '#7c3aed', '#db2777', '#0891b2', '#ea580c'];

type ProductSourceRow = { sheetName: string; rowNumber: number };
type PortfolioProduct = BrandModelRecord & { sourceRows: ProductSourceRow[] };

function normalizeProductKey(value: string): string {
  return value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}

function rankModelsByQuantity(products: BrandModelRecord[]): { label: string; quantity: number }[] {
  const models = new Map<string, { label: string; quantity: number }>();
  for (const product of products) {
    if (product.quantity === null || !Number.isFinite(product.quantity)) continue;
    const unit = product.unit.trim();
    const key = JSON.stringify([
      normalizeProductKey(product.brand),
      normalizeProductKey(product.model),
      normalizeProductKey(unit),
    ]);
    const current = models.get(key);
    if (current) {
      current.quantity += product.quantity;
    } else {
      models.set(key, {
        label: `${product.brand} · ${product.model}${unit ? ` (${unit})` : ''}`,
        quantity: product.quantity,
      });
    }
  }
  return Array.from(models.values())
    .sort((left, right) => right.quantity - left.quantity || left.label.localeCompare(right.label))
    .slice(0, 8);
}

function aggregatePortfolioProducts(products: BrandModelRecord[]): PortfolioProduct[] {
  const grouped = new Map<string, PortfolioProduct>();
  const productsByProject = new Map<string, BrandModelRecord[]>();

  for (const product of products) {
    const projectProducts = productsByProject.get(product.projectId) || [];
    projectProducts.push(product);
    productsByProject.set(product.projectId, projectProducts);
  }

  const portfolioSourceProducts = Array.from(productsByProject.values()).flatMap(filterMirroredEwsProducts);
  for (const product of portfolioSourceProducts) {
    const groupKey = JSON.stringify([
      product.projectId,
      normalizeProductKey(product.brand),
      normalizeProductKey(product.model),
      normalizeProductKey(product.partNumber),
      normalizeProductKey(product.unit),
    ]);
    const sourceRow = { sheetName: product.sheetName, rowNumber: product.rowNumber };
    const existing = grouped.get(groupKey);

    if (!existing) {
      grouped.set(groupKey, { ...product, sourceRows: [sourceRow] });
      continue;
    }

    const isRepeatedSourceRow = Boolean(sourceRow.sheetName) && existing.sourceRows.some(
      (row) => row.sheetName === sourceRow.sheetName && row.rowNumber === sourceRow.rowNumber,
    );
    if (isRepeatedSourceRow) continue;

    existing.sourceRows.push(sourceRow);
    if (product.quantity !== null && Number.isFinite(product.quantity)) {
      existing.quantity = (existing.quantity ?? 0) + product.quantity;
    }
  }

  return Array.from(grouped.values());
}

export function BrandModelsPage() {
  const navigate = useNavigate();
  const [products, setProducts] = useState<BrandModelRecord[]>([]);
  const [search, setSearch] = useState('');
  const [sourceFilter, setSourceFilter] = useState('all');
  const [isLoading, setIsLoading] = useState(true);

  async function loadProducts() {
    setIsLoading(true);
    try {
      const response = await apiClient.getBrandModels();
      setProducts(response.products || []);
    } catch (error: any) {
      toast.error(error.message || 'Failed to load the Brand & Model portfolio.');
    } finally {
      setIsLoading(false);
    }
  }

  useEffect(() => {
    loadProducts();
  }, []);

  const portfolioProducts = useMemo(() => aggregatePortfolioProducts(products), [products]);

  const filteredProducts = useMemo(() => {
    const query = search.trim().toLowerCase();
    return portfolioProducts.filter((product) => {
      if (sourceFilter !== 'all' && product.sourceType.toLowerCase() !== sourceFilter) return false;
      if (!query) return true;
      return [product.brand, product.model, product.partNumber, product.projectName, product.client]
        .some((value) => value.toLowerCase().includes(query));
    });
  }, [portfolioProducts, search, sourceFilter]);

  const brandCount = useMemo(
    () => new Set(portfolioProducts.map((product) => normalizeProductKey(product.brand)).filter(Boolean)).size,
    [portfolioProducts],
  );
  const modelCount = useMemo(
    () => new Set(portfolioProducts.map((product) => `${normalizeProductKey(product.brand)}|${normalizeProductKey(product.model)}`)).size,
    [portfolioProducts],
  );
  const soldCount = useMemo(() => portfolioProducts.filter((product) => product.sourceType === 'Sold').length, [portfolioProducts]);
  const proposedCount = useMemo(() => portfolioProducts.filter((product) => product.sourceType === 'Proposed').length, [portfolioProducts]);

  const filteredBrandModels = useMemo(() => {
    const modelsByBrand = new Map<string, { brand: string; models: Set<string> }>();
    for (const product of filteredProducts) {
      const brandKey = normalizeProductKey(product.brand);
      const brand = modelsByBrand.get(brandKey) || { brand: product.brand, models: new Set<string>() };
      brand.models.add(normalizeProductKey(product.model));
      modelsByBrand.set(brandKey, brand);
    }
    return Array.from(modelsByBrand.values(), ({ brand, models }) => ({ brand, models: models.size }))
      .sort((left, right) => right.models - left.models || left.brand.localeCompare(right.brand))
      .slice(0, 8);
  }, [filteredProducts]);

  const topModelsByQuantity = useMemo(() => rankModelsByQuantity(filteredProducts), [filteredProducts]);
  const topSoldModelsByQuantity = useMemo(
    () => rankModelsByQuantity(filteredProducts.filter((product) => product.sourceType === 'Sold')),
    [filteredProducts],
  );

  const sourceChartData = useMemo(() => [
    { name: 'Sold · Projects', entries: filteredProducts.filter((product) => product.sourceType === 'Sold').length },
    { name: 'Proposed · Proposals', entries: filteredProducts.filter((product) => product.sourceType === 'Proposed').length },
  ], [filteredProducts]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-sm font-medium text-blue-700">Digital Audio Visual Management</p>
          <h1 className="mt-1 text-3xl font-bold text-gray-900">Brand &amp; Model</h1>
          <p className="mt-2 max-w-2xl text-sm text-gray-500">
            A portfolio view of products captured in project and proposal EWS workbooks.
          </p>
        </div>
        <Button variant="outline" onClick={loadProducts} disabled={isLoading} className="gap-2">
          <RefreshCw className={`h-4 w-4 ${isLoading ? 'animate-spin' : ''}`} /> Refresh
        </Button>
      </div>

      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <div className="rounded-lg border border-gray-200 bg-white p-4 shadow-sm">
          <p className="text-xs font-medium uppercase tracking-wide text-gray-500">Portfolio entries</p>
          <p className="mt-2 text-2xl font-semibold text-gray-900">{portfolioProducts.length.toLocaleString()}</p>
        </div>
        <div className="rounded-lg border border-gray-200 bg-white p-4 shadow-sm">
          <p className="text-xs font-medium uppercase tracking-wide text-gray-500">Brands</p>
          <p className="mt-2 text-2xl font-semibold text-gray-900">{brandCount.toLocaleString()}</p>
        </div>
        <div className="rounded-lg border border-gray-200 bg-white p-4 shadow-sm">
          <p className="text-xs font-medium uppercase tracking-wide text-gray-500">Unique brand / models</p>
          <p className="mt-2 text-2xl font-semibold text-gray-900">{modelCount.toLocaleString()}</p>
        </div>
        <div className="rounded-lg border border-gray-200 bg-white p-4 shadow-sm">
          <p className="text-xs font-medium uppercase tracking-wide text-gray-500">Sold / Proposed entries</p>
          <p className="mt-2 text-2xl font-semibold text-gray-900">{soldCount} <span className="text-base font-normal text-gray-400">/</span> {proposedCount}</p>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2 2xl:grid-cols-4">
        <section className="rounded-xl border border-gray-200 bg-white shadow-sm">
          <div className="border-b border-gray-100 px-4 py-3">
            <h2 className="text-sm font-semibold text-gray-900">Sold vs proposed</h2>
            <p className="mt-1 text-xs text-gray-500">Portfolio entries in the current view</p>
          </div>
          <div className="h-[280px] p-3">
            {isLoading ? (
              <div className="flex h-full items-center justify-center text-sm text-gray-500">Loading chart…</div>
            ) : filteredProducts.length ? (
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie data={sourceChartData} dataKey="entries" nameKey="name" cx="50%" cy="45%" outerRadius={78} label>
                    {sourceChartData.map((entry, index) => (
                      <Cell key={entry.name} fill={chartColors[index]} />
                    ))}
                  </Pie>
                  <Tooltip formatter={(value) => [Number(value).toLocaleString(), 'Entries']} />
                  <Legend verticalAlign="bottom" height={34} />
                </PieChart>
              </ResponsiveContainer>
            ) : (
              <div className="flex h-full items-center justify-center text-sm text-gray-500">No matching portfolio entries.</div>
            )}
          </div>
        </section>

        <section className="rounded-xl border border-gray-200 bg-white shadow-sm">
          <div className="border-b border-gray-100 px-4 py-3">
            <h2 className="text-sm font-semibold text-gray-900">Unique models by brand</h2>
            <p className="mt-1 text-xs text-gray-500">Brands with the broadest model range</p>
          </div>
          <div className="h-[280px] p-3">
            {isLoading ? (
              <div className="flex h-full items-center justify-center text-sm text-gray-500">Loading chart…</div>
            ) : filteredBrandModels.length ? (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={filteredBrandModels} layout="vertical" margin={{ top: 4, right: 16, bottom: 4, left: 4 }}>
                  <CartesianGrid strokeDasharray="3 3" horizontal={false} />
                  <XAxis type="number" allowDecimals={false} />
                  <YAxis type="category" dataKey="brand" width={95} tick={{ fontSize: 11 }} />
                  <Tooltip formatter={(value) => [Number(value).toLocaleString(), 'Unique models']} />
                  <Bar dataKey="models" fill="#2563eb" radius={[0, 4, 4, 0]} />
                </BarChart>
              </ResponsiveContainer>
            ) : (
              <div className="flex h-full items-center justify-center text-sm text-gray-500">No brand data in this view.</div>
            )}
          </div>
        </section>

        <section className="rounded-xl border border-gray-200 bg-white shadow-sm">
          <div className="border-b border-gray-100 px-4 py-3">
            <h2 className="text-sm font-semibold text-gray-900">Top models by quantity</h2>
            <p className="mt-1 text-xs text-gray-500">Known quantities, grouped by unit</p>
          </div>
          <div className="h-[280px] p-3">
            {isLoading ? (
              <div className="flex h-full items-center justify-center text-sm text-gray-500">Loading chart…</div>
            ) : topModelsByQuantity.length ? (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={topModelsByQuantity} layout="vertical" margin={{ top: 4, right: 16, bottom: 4, left: 4 }}>
                  <CartesianGrid strokeDasharray="3 3" horizontal={false} />
                  <XAxis type="number" allowDecimals />
                  <YAxis type="category" dataKey="label" width={150} tick={{ fontSize: 10 }} />
                  <Tooltip formatter={(value) => [quantityFormat.format(Number(value)), 'Quantity']} />
                  <Bar dataKey="quantity" fill="#0f766e" radius={[0, 4, 4, 0]} />
                </BarChart>
              </ResponsiveContainer>
            ) : (
              <div className="flex h-full items-center justify-center text-sm text-gray-500">No known quantities in this view.</div>
            )}
          </div>
        </section>

        <section className="rounded-xl border border-gray-200 bg-white shadow-sm">
          <div className="border-b border-gray-100 px-4 py-3">
            <h2 className="text-sm font-semibold text-gray-900">Most sold models</h2>
            <p className="mt-1 text-xs text-gray-500">Quantities from project records, grouped by unit</p>
          </div>
          <div className="h-[280px] p-3">
            {isLoading ? (
              <div className="flex h-full items-center justify-center text-sm text-gray-500">Loading chart…</div>
            ) : topSoldModelsByQuantity.length ? (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={topSoldModelsByQuantity} layout="vertical" margin={{ top: 4, right: 16, bottom: 4, left: 4 }}>
                  <CartesianGrid strokeDasharray="3 3" horizontal={false} />
                  <XAxis type="number" allowDecimals />
                  <YAxis type="category" dataKey="label" width={150} tick={{ fontSize: 10 }} />
                  <Tooltip formatter={(value) => [quantityFormat.format(Number(value)), 'Sold quantity']} />
                  <Bar dataKey="quantity" fill="#16a34a" radius={[0, 4, 4, 0]} />
                </BarChart>
              </ResponsiveContainer>
            ) : (
              <div className="flex h-full items-center justify-center text-sm text-gray-500">No sold project quantities in this view.</div>
            )}
          </div>
        </section>
      </div>

      <div className="rounded-xl border border-gray-200 bg-white shadow-sm">
        <div className="flex flex-col gap-3 border-b border-gray-200 p-4 md:flex-row">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
            <Input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search brand, model, project, or client"
              className="pl-9"
            />
          </div>
          <Select value={sourceFilter} onValueChange={setSourceFilter}>
            <SelectTrigger className="md:w-48"><SelectValue placeholder="Source" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All sources</SelectItem>
              <SelectItem value="sold">Sold · Projects</SelectItem>
              <SelectItem value="proposed">Proposed · Proposals</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[950px] border-collapse text-sm">
            <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-gray-500">
              <tr>
                <th className="px-4 py-3 font-medium">Brand</th>
                <th className="px-4 py-3 font-medium">Model</th>
                <th className="px-4 py-3 font-medium">Part #</th>
                <th className="px-4 py-3 font-medium text-right">Quantity</th>
                <th className="px-4 py-3 font-medium">Source</th>
                <th className="px-4 py-3 font-medium">Project / Proposal</th>
                <th className="px-4 py-3 font-medium">Client</th>
                <th className="px-4 py-3 font-medium text-right">EWS</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {isLoading ? (
                <tr><td colSpan={8} className="px-4 py-14 text-center text-gray-500">Loading product lines…</td></tr>
              ) : filteredProducts.length > 0 ? filteredProducts.map((product, index) => (
                <tr key={`${product.projectId}-${product.sheetName}-${product.rowNumber}-${product.brand}-${index}`} className="hover:bg-slate-50">
                  <td className="px-4 py-3 font-medium text-gray-900">{product.brand}</td>
                  <td className="px-4 py-3 text-gray-700">{product.model}</td>
                  <td className="px-4 py-3 text-gray-500">{product.partNumber || '—'}</td>
                  <td className="px-4 py-3 text-right tabular-nums text-gray-700">
                    {product.quantity === null ? '—' : `${quantityFormat.format(product.quantity)}${product.unit ? ` ${product.unit}` : ''}`}
                  </td>
                  <td className="px-4 py-3">
                    <Badge variant="secondary" className={product.sourceType === 'Sold' ? 'bg-emerald-100 text-emerald-800' : 'bg-blue-100 text-blue-800'}>
                      {product.sourceType}
                    </Badge>
                  </td>
                  <td className="max-w-[260px] truncate px-4 py-3 font-medium text-gray-800" title={product.projectName}>{product.projectName}</td>
                  <td className="max-w-[200px] truncate px-4 py-3 text-gray-600" title={product.client}>{product.client}</td>
                  <td className="px-4 py-3 text-right">
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => navigate(`/projects/${product.projectId}/ews`)}
                      aria-label={`Open EWS for ${product.projectName}`}
                      title={`Source rows: ${product.sourceRows.map((row) => `${row.sheetName || 'Worksheet'} · row ${row.rowNumber}`).join(', ')}`}
                    >
                      <ArrowUpRight className="h-4 w-4" />
                    </Button>
                  </td>
                </tr>
              )) : (
                <tr>
                  <td colSpan={8} className="px-4 py-14 text-center">
                    <PackageSearch className="mx-auto h-10 w-10 text-gray-300" />
                    <p className="mt-3 font-medium text-gray-800">{products.length ? 'No matching items' : 'No EWS brand/model lines yet'}</p>
                    <p className="mt-1 text-sm text-gray-500">
                      {products.length ? 'Try another search or source filter.' : 'Upload an EWS workbook from a project or proposal to fill this portfolio.'}
                    </p>
                    {!products.length && <Button variant="outline" className="mt-4" onClick={() => navigate('/projects')}>Go to Projects</Button>}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <div className="border-t border-gray-100 px-4 py-3 text-xs text-gray-500">
          Showing {filteredProducts.length.toLocaleString()} of {portfolioProducts.length.toLocaleString()} portfolio entries. Repeated products within a project are combined and quantities are added.
        </div>
      </div>
    </div>
  );
}
