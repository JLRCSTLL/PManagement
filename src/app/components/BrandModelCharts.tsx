import { useMemo } from 'react';
import { Bar, BarChart, CartesianGrid, Cell, Legend, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { BrandModelRecord } from '../lib/api';
import { normalizeProductKey } from '../lib/brandModelPortfolio';

const quantityFormat = new Intl.NumberFormat('en-PH', { maximumFractionDigits: 2 });
const chartColors = ['#2563eb', '#16a34a', '#f59e0b', '#0f766e', '#7c3aed', '#db2777', '#0891b2', '#ea580c'];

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

interface BrandModelChartsProps {
  products: BrandModelRecord[];
  isLoading?: boolean;
}

export function BrandModelCharts({ products, isLoading = false }: BrandModelChartsProps) {
  const filteredBrandModels = useMemo(() => {
    const modelsByBrand = new Map<string, { brand: string; models: Set<string> }>();
    for (const product of products) {
      const brandKey = normalizeProductKey(product.brand);
      const brand = modelsByBrand.get(brandKey) || { brand: product.brand, models: new Set<string>() };
      brand.models.add(normalizeProductKey(product.model));
      modelsByBrand.set(brandKey, brand);
    }
    return Array.from(modelsByBrand.values(), ({ brand, models }) => ({ brand, models: models.size }))
      .sort((left, right) => right.models - left.models || left.brand.localeCompare(right.brand))
      .slice(0, 8);
  }, [products]);

  const topModelsByQuantity = useMemo(() => rankModelsByQuantity(products), [products]);
  const topSoldModelsByQuantity = useMemo(
    () => rankModelsByQuantity(products.filter((product) => product.sourceType === 'Sold')),
    [products],
  );
  const sourceChartData = useMemo(() => [
    { name: 'Sold · Projects', entries: products.filter((product) => product.sourceType === 'Sold').length },
    { name: 'Proposed · Proposals', entries: products.filter((product) => product.sourceType === 'Proposed').length },
  ], [products]);

  return (
    <div className="grid grid-cols-1 gap-4 xl:grid-cols-2 2xl:grid-cols-4">
      <section className="rounded-xl border border-gray-200 bg-white shadow-sm">
        <div className="border-b border-gray-100 px-4 py-3">
          <h2 className="text-sm font-semibold text-gray-900">Sold vs proposed</h2>
          <p className="mt-1 text-xs text-gray-500">Portfolio entries in the current view</p>
        </div>
        <div className="h-[280px] p-3">
          {isLoading ? (
            <div className="flex h-full items-center justify-center text-sm text-gray-500">Loading chart…</div>
          ) : products.length ? (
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
  );
}
