import type { BrandModelRecord } from './api';
import { filterMirroredEwsProducts } from './ewsWorkbook';

export type ProductSourceRow = { sheetName: string; rowNumber: number };
export type PortfolioProduct = BrandModelRecord & { sourceRows: ProductSourceRow[] };

export function normalizeProductKey(value: string): string {
  return value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}

export function aggregatePortfolioProducts(products: BrandModelRecord[]): PortfolioProduct[] {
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
