import * as XLSX from 'xlsx';
import type { CSSProperties } from 'react';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import standardEwsTemplateUrl from '../../assets/DAV_EWS_Standard.xlsx?url';

export interface EwsProduct {
  brand: string;
  model: string;
  partNumber: string;
  quantity: number | null;
  unit: string;
  sheetName: string;
  rowNumber: number;
}

export interface EwsCellEdit {
  sheetName: string;
  address: string;
  input: string;
}

export interface EwsFormulaResult {
  sheetName: string;
  address: string;
  formula: string;
  value: number;
}

export interface EwsWorkbookEdits {
  edits: EwsCellEdit[];
  formulaResults: EwsFormulaResult[];
}

export type EwsWorkbook = XLSX.WorkBook;

export const MAX_EWS_FILE_BYTES = 4 * 1024 * 1024;
const MAX_EWS_UNPACKED_BYTES = 40 * 1024 * 1024;
const MAX_EWS_ARCHIVE_ENTRIES = 500;

export function getVisibleEwsSheetNames(workbook: EwsWorkbook): string[] {
  const sheetMetadata = workbook.Workbook?.Sheets || [];
  return workbook.SheetNames.filter((sheetName, index) => {
    const metadata = sheetMetadata.find((sheet) => sheet.name === sheetName) || sheetMetadata[index];
    return metadata?.Hidden !== 1 && metadata?.Hidden !== 2;
  });
}

export async function loadStandardEwsTemplate(): Promise<Uint8Array> {
  const response = await fetch(standardEwsTemplateUrl);
  if (!response.ok) throw new Error('The DAV standard EWS template could not be loaded.');
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength > MAX_EWS_FILE_BYTES) throw new Error('The DAV standard EWS template is larger than the supported limit.');
  return bytes;
}

function readU16(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function readU32(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
}

function validateZipSize(bytes: Uint8Array): void {
  const minimumEndOffset = Math.max(0, bytes.length - 65_557);
  let endRecordOffset = -1;
  for (let offset = bytes.length - 22; offset >= minimumEndOffset; offset -= 1) {
    if (readU32(bytes, offset) === 0x06054b50) {
      endRecordOffset = offset;
      break;
    }
  }
  if (endRecordOffset < 0) throw new Error('This file is not a valid .xlsx workbook.');

  const entryCount = readU16(bytes, endRecordOffset + 10);
  let cursor = readU32(bytes, endRecordOffset + 16);
  if (entryCount > MAX_EWS_ARCHIVE_ENTRIES || cursor >= bytes.length) {
    throw new Error('This workbook contains too many files to edit here.');
  }

  let unpackedBytes = 0;
  const decoder = new TextDecoder();
  for (let entry = 0; entry < entryCount; entry += 1) {
    if (readU32(bytes, cursor) !== 0x02014b50) throw new Error('This workbook archive is damaged.');
    const compressedSize = readU32(bytes, cursor + 20);
    const unpackedSize = readU32(bytes, cursor + 24);
    const nameLength = readU16(bytes, cursor + 28);
    const extraLength = readU16(bytes, cursor + 30);
    const commentLength = readU16(bytes, cursor + 32);
    if (compressedSize === 0xffffffff || unpackedSize === 0xffffffff) {
      throw new Error('Very large Zip64 workbooks are not supported by the online editor.');
    }
    const name = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLength));
    if (name.startsWith('/') || name.split('/').includes('..')) {
      throw new Error('This workbook contains an invalid archive path.');
    }
    unpackedBytes += unpackedSize;
    if (unpackedBytes > MAX_EWS_UNPACKED_BYTES) {
      throw new Error('This workbook expands beyond the 40 MB online editing limit.');
    }
    cursor += 46 + nameLength + extraLength + commentLength;
    if (cursor > bytes.length) throw new Error('This workbook archive is damaged.');
  }
}

export function readEwsWorkbook(bytes: ArrayBuffer | Uint8Array): EwsWorkbook {
  const source = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (source.byteLength < 22) throw new Error('The workbook is empty or damaged.');
  if (source.byteLength > MAX_EWS_FILE_BYTES) throw new Error('EWS workbooks must be 4 MB or smaller.');
  validateZipSize(source);
  const workbook = XLSX.read(source, {
    type: 'array',
    cellStyles: true,
    cellFormula: true,
    sheetStubs: true,
  });
  if (!workbook.SheetNames.length) throw new Error('The workbook does not contain any worksheets.');
  applyOpenXmlCellStyles(workbook, source);
  return workbook;
}

function asText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean') return String(value).trim();
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString().slice(0, 10);
  return '';
}

function normalizeHeader(value: unknown): string {
  return asText(value).toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function findHeaderColumn(headers: string[], aliases: string[]): number {
  const normalizedAliases = new Set(aliases.map(normalizeHeader));
  return headers.findIndex((header) => normalizedAliases.has(header));
}

function readSheetValue(sheet: XLSX.WorkSheet, row: number, column: number): unknown {
  const cell = sheet[XLSX.utils.encode_cell({ r: row, c: column })] as XLSX.CellObject | undefined;
  return cell?.v;
}

function normalizeProductIdentity(value: string): string {
  return value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * Some EWS workbooks include a combined equipment sheet and smaller sheets
 * that repeat subsets of its product rows. Ignore a smaller sheet only when
 * every product identity on it is covered by a larger sheet.
 */
export function filterMirroredEwsProducts<T extends Pick<EwsProduct, 'brand' | 'model' | 'partNumber' | 'unit' | 'sheetName'>>(
  products: T[],
): T[] {
  const productsBySheet = new Map<string, T[]>();
  for (const product of products) {
    const sheetName = product.sheetName.trim();
    if (!sheetName) continue;
    const sheetProducts = productsBySheet.get(sheetName) || [];
    sheetProducts.push(product);
    productsBySheet.set(sheetName, sheetProducts);
  }

  const identitiesBySheet = new Map<string, Map<string, number>>();
  for (const [sheetName, sheetProducts] of productsBySheet) {
    const counts = new Map<string, number>();
    for (const product of sheetProducts) {
      const identity = JSON.stringify([
        normalizeProductIdentity(product.brand),
        normalizeProductIdentity(product.model),
        normalizeProductIdentity(product.partNumber),
        normalizeProductIdentity(product.unit),
      ]);
      counts.set(identity, (counts.get(identity) || 0) + 1);
    }
    identitiesBySheet.set(sheetName, counts);
  }

  const mirroredSheets = new Set<string>();
  for (const [candidateName, candidateCounts] of identitiesBySheet) {
    const candidateSize = Array.from(candidateCounts.values()).reduce((sum, count) => sum + count, 0);
    for (const [largerName, largerCounts] of identitiesBySheet) {
      const largerSize = Array.from(largerCounts.values()).reduce((sum, count) => sum + count, 0);
      if (candidateName === largerName || candidateSize >= largerSize) continue;

      const isSubset = Array.from(candidateCounts).every(
        ([identity, count]) => (largerCounts.get(identity) || 0) >= count,
      );
      if (isSubset) {
        mirroredSheets.add(candidateName);
        break;
      }
    }
  }

  return products.filter((product) => !mirroredSheets.has(product.sheetName.trim()));
}

export function extractEwsProducts(workbook: EwsWorkbook): EwsProduct[] {
  const products: EwsProduct[] = [];
  const brandAliases = ['brand', 'brand name', 'manufacturer', 'make'];
  const modelAliases = ['model', 'model number', 'model no', 'model #'];
  const partAliases = ['part #', 'part no', 'part number', 'sku'];
  const quantityAliases = ['qty', 'quantity', 'order qty', 'order quantity'];
  const unitAliases = ['uom', 'unit', 'units'];

  for (const sheetName of getVisibleEwsSheetNames(workbook)) {
    const sheet = workbook.Sheets[sheetName];
    if (!sheet?.['!ref']) continue;
    const range = XLSX.utils.decode_range(sheet['!ref']);
    const lastHeaderRow = Math.min(range.e.r, 39);
    let headerRow = -1;
    let brandColumn = -1;
    let modelColumn = -1;
    let partColumn = -1;
    let quantityColumn = -1;
    let unitColumn = -1;

    for (let row = range.s.r; row <= lastHeaderRow; row += 1) {
      const headers = Array.from({ length: range.e.c - range.s.c + 1 }, (_, index) =>
        normalizeHeader(readSheetValue(sheet, row, range.s.c + index)),
      );
      const brand = findHeaderColumn(headers, brandAliases);
      const model = findHeaderColumn(headers, modelAliases);
      if (brand < 0 || model < 0) continue;
      headerRow = row;
      brandColumn = range.s.c + brand;
      modelColumn = range.s.c + model;
      const part = findHeaderColumn(headers, partAliases);
      const quantity = findHeaderColumn(headers, quantityAliases);
      const unit = findHeaderColumn(headers, unitAliases);
      partColumn = part < 0 ? -1 : range.s.c + part;
      quantityColumn = quantity < 0 ? -1 : range.s.c + quantity;
      unitColumn = unit < 0 ? -1 : range.s.c + unit;
      break;
    }

    if (headerRow < 0) continue;
    for (let row = headerRow + 1; row <= range.e.r; row += 1) {
      const brand = asText(readSheetValue(sheet, row, brandColumn));
      const model = asText(readSheetValue(sheet, row, modelColumn));
      if (!brand || !model || /^(total|subtotal|grand total|brand|model)$/i.test(brand)) continue;
      const rawQuantity = quantityColumn >= 0 ? readSheetValue(sheet, row, quantityColumn) : null;
      const quantityNumber = typeof rawQuantity === 'number'
        ? rawQuantity
        : Number(String(rawQuantity ?? '').replace(/,/g, '').trim());
      products.push({
        brand: brand.slice(0, 200),
        model: model.slice(0, 300),
        partNumber: partColumn >= 0 ? asText(readSheetValue(sheet, row, partColumn)).slice(0, 200) : '',
        quantity: Number.isFinite(quantityNumber) ? quantityNumber : null,
        unit: unitColumn >= 0 ? asText(readSheetValue(sheet, row, unitColumn)).slice(0, 50) : '',
        sheetName: sheetName.slice(0, 100),
        rowNumber: row + 1,
      });
    }
  }

  return filterMirroredEwsProducts(products).slice(0, 2_000);
}

export function workbookToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x4000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const chunk = bytes.subarray(offset, Math.min(offset + chunkSize, bytes.length));
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

export function workbookFromBase64(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function tokenizeFormula(formula: string): string[] | null {
  const tokens: string[] = [];
  const pattern = /\s*(?:(\d+(?:\.\d*)?(?:[Ee][+-]?\d+)?|\.\d+(?:[Ee][+-]?\d+)?)|(\$?[A-Z]{1,3}\$?\d+)|([A-Z_][A-Z0-9_.]*)|([()+\-*/^:,]))/gy;
  let position = 0;
  const source = formula.trim().replace(/^=/, '').toUpperCase();
  while (position < source.length) {
    pattern.lastIndex = position;
    const match = pattern.exec(source);
    if (!match || match.index !== position) return null;
    tokens.push(match[1] || match[2] || match[3] || match[4]);
    position = pattern.lastIndex;
  }
  return tokens;
}

type FormulaArg = number | FormulaArg[];

function calculateSimpleFormula(
  formula: string,
  sheetName: string,
  workbook: EwsWorkbook,
  visiting: Set<string>,
): number | null {
  const tokens = tokenizeFormula(formula);
  if (!tokens) return null;
  let cursor = 0;
  const currentSheet = workbook.Sheets[sheetName];

  const cellNumber = (address: string): number | null => {
    const cell = currentSheet?.[address] as XLSX.CellObject | undefined;
    if (!cell) return 0;
    if (cell.f) {
      const key = `${sheetName}!${address}`;
      if (visiting.has(key)) return null;
      visiting.add(key);
      const calculated = calculateSimpleFormula(cell.f, sheetName, workbook, visiting);
      visiting.delete(key);
      if (calculated !== null) cell.v = calculated;
      if (calculated !== null) return calculated;
    }
    if (typeof cell.v === 'number' && Number.isFinite(cell.v)) return cell.v;
    if (typeof cell.v === 'boolean') return cell.v ? 1 : 0;
    if (typeof cell.v === 'string' && cell.v.trim() !== '' && Number.isFinite(Number(cell.v))) return Number(cell.v);
    return 0;
  };

  const parseExpression = (): FormulaArg | null => {
    let value = parseTerm();
    if (value === null || Array.isArray(value)) return null;
    while (tokens[cursor] === '+' || tokens[cursor] === '-') {
      const operator = tokens[cursor++];
      const right = parseTerm();
      if (right === null || Array.isArray(right)) return null;
      value = operator === '+' ? value + right : value - right;
    }
    return value;
  };

  const parseTerm = (): FormulaArg | null => {
    let value = parsePower();
    if (value === null || Array.isArray(value)) return null;
    while (tokens[cursor] === '*' || tokens[cursor] === '/') {
      const operator = tokens[cursor++];
      const right = parsePower();
      if (right === null || Array.isArray(right)) return null;
      if (operator === '/' && right === 0) return null;
      value = operator === '*' ? value * right : value / right;
    }
    return value;
  };

  const parsePower = (): FormulaArg | null => {
    let value = parseUnary();
    if (value === null || Array.isArray(value)) return null;
    if (tokens[cursor] === '^') {
      cursor += 1;
      const exponent = parsePower();
      if (exponent === null || Array.isArray(exponent)) return null;
      value = value ** exponent;
    }
    return Number.isFinite(value) ? value : null;
  };

  const parseUnary = (): FormulaArg | null => {
    if (tokens[cursor] === '+') {
      cursor += 1;
      return parseUnary();
    }
    if (tokens[cursor] === '-') {
      cursor += 1;
      const value = parseUnary();
      return value === null || Array.isArray(value) ? null : -value;
    }
    return parsePrimary();
  };

  const parsePrimary = (): FormulaArg | null => {
    const token = tokens[cursor];
    if (!token) return null;
    if (token === '(') {
      cursor += 1;
      const value = parseExpression();
      if (tokens[cursor++] !== ')') return null;
      return value;
    }
    if (/^(?:\d|\.)/.test(token)) {
      cursor += 1;
      return Number(token);
    }
    if (/^\$?[A-Z]{1,3}\$?\d+$/.test(token)) {
      cursor += 1;
      const first = token.replace(/\$/g, '');
      if (tokens[cursor] !== ':') {
        return cellNumber(first);
      }
      cursor += 1;
      const lastToken = tokens[cursor++];
      if (!lastToken || !/^\$?[A-Z]{1,3}\$?\d+$/.test(lastToken)) return null;
      const firstCell = XLSX.utils.decode_cell(first);
      const lastCell = XLSX.utils.decode_cell(lastToken.replace(/\$/g, ''));
      if (lastCell.r - firstCell.r > 5_000 || lastCell.c - firstCell.c > 60) return null;
      const values: number[] = [];
      for (let row = Math.min(firstCell.r, lastCell.r); row <= Math.max(firstCell.r, lastCell.r); row += 1) {
        for (let column = Math.min(firstCell.c, lastCell.c); column <= Math.max(firstCell.c, lastCell.c); column += 1) {
          values.push(cellNumber(XLSX.utils.encode_cell({ r: row, c: column })) ?? 0);
        }
      }
      return values;
    }
    if (/^[A-Z_][A-Z0-9_.]*$/.test(token) && tokens[cursor + 1] === '(') {
      const name = token;
      cursor += 2;
      const args: FormulaArg[] = [];
      if (tokens[cursor] !== ')') {
        while (cursor < tokens.length) {
          const argument = parseExpression();
          if (argument === null) return null;
          args.push(argument);
          if (tokens[cursor] !== ',') break;
          cursor += 1;
        }
      }
      if (tokens[cursor++] !== ')') return null;
      const flattenArgument = (argument: FormulaArg): number[] =>
        typeof argument === 'number' ? [argument] : argument.flatMap(flattenArgument);
      const values = args.flatMap(flattenArgument);
      if (name === 'SUM') return values.reduce((sum, value) => sum + value, 0);
      if (name === 'AVERAGE') return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
      if (name === 'MIN') return values.length ? Math.min(...values) : 0;
      if (name === 'MAX') return values.length ? Math.max(...values) : 0;
      if (name === 'COUNT') return values.filter((value) => Number.isFinite(value)).length;
      return null;
    }
    return null;
  };

  const result = parseExpression();
  if (result === null || Array.isArray(result) || cursor !== tokens.length || !Number.isFinite(result)) return null;
  return result;
}

export function applyEwsCellEdit(workbook: EwsWorkbook, sheetName: string, address: string, input: string): void {
  const sheet = workbook.Sheets[sheetName];
  if (!sheet) throw new Error('Worksheet not found.');
  const editedCell = XLSX.utils.decode_cell(address);
  const priorRange = sheet['!ref'] ? XLSX.utils.decode_range(sheet['!ref']) : { s: { r: 0, c: 0 }, e: { r: 0, c: 0 } };
  sheet['!ref'] = XLSX.utils.encode_range({
    s: priorRange.s,
    e: { r: Math.max(priorRange.e.r, editedCell.r), c: Math.max(priorRange.e.c, editedCell.c) },
  });
  const priorCell = sheet[address] as XLSX.CellObject | undefined;
  const style = priorCell?.s;
  const normalized = input.trim();

  if (normalized === '') {
    sheet[address] = { ...(priorCell || {}), ...(style ? { s: style } : {}), v: '', t: 's' };
    delete (sheet[address] as XLSX.CellObject).f;
    delete (sheet[address] as XLSX.CellObject).w;
    return;
  }
  if (normalized.startsWith('=')) {
    sheet[address] = { ...(priorCell || {}), ...(style ? { s: style } : {}), f: normalized.slice(1), v: priorCell?.v, t: 'n' };
    delete (sheet[address] as XLSX.CellObject).w;
    return;
  }
  if (normalized === 'TRUE' || normalized === 'FALSE') {
    sheet[address] = { ...(priorCell || {}), ...(style ? { s: style } : {}), v: normalized === 'TRUE', t: 'b' };
  } else if (/^-?(?:\d+\.?\d*|\.\d+)(?:[Ee][+-]?\d+)?$/.test(normalized)) {
    sheet[address] = { ...(priorCell || {}), ...(style ? { s: style } : {}), v: Number(normalized), t: 'n' };
  } else {
    sheet[address] = { ...(priorCell || {}), ...(style ? { s: style } : {}), v: input, t: 's' };
  }
  delete (sheet[address] as XLSX.CellObject).f;
  delete (sheet[address] as XLSX.CellObject).w;
}

export function recalculateEwsFormulas(workbook: EwsWorkbook): EwsFormulaResult[] {
  const results: EwsFormulaResult[] = [];
  for (const sheetName of workbook.SheetNames) {
    const sheet = workbook.Sheets[sheetName];
    for (const [address, unknownCell] of Object.entries(sheet)) {
      if (address.startsWith('!')) continue;
      const cell = unknownCell as XLSX.CellObject;
      if (!cell?.f) continue;
      const value = calculateSimpleFormula(cell.f, sheetName, workbook, new Set([`${sheetName}!${address}`]));
      if (value === null) continue;
      cell.v = value;
      cell.t = 'n';
      cell.w = cell.z ? XLSX.SSF.format(cell.z, value) : String(value);
      results.push({ sheetName, address, formula: cell.f, value });
    }
  }
  return results;
}

function xmlEscape(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

function xmlUnescape(value: string): string {
  return value.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

function parseXmlAttributes(text: string): Record<string, string> {
  const attributes: Record<string, string> = {};
  const pattern = /([\w:.-]+)\s*=\s*"([^"]*)"/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text))) attributes[match[1]] = xmlUnescape(match[2]);
  return attributes;
}

function resolveWorksheetPaths(files: Record<string, Uint8Array>): Map<string, string> {
  const workbookXml = files['xl/workbook.xml'];
  const relsXml = files['xl/_rels/workbook.xml.rels'];
  if (!workbookXml || !relsXml) throw new Error('The uploaded workbook is missing worksheet metadata.');
  const rels = new Map<string, string>();
  const relationshipPattern = /<Relationship\b([^>]*?)\/?\s*>/g;
  let relationship: RegExpExecArray | null;
  while ((relationship = relationshipPattern.exec(strFromU8(relsXml)))) {
    const attrs = parseXmlAttributes(relationship[1]);
    if (attrs.Id && attrs.Target) rels.set(attrs.Id, attrs.Target);
  }

  const paths = new Map<string, string>();
  const sheetPattern = /<sheet\b([^>]*?)\/?\s*>/g;
  let sheet: RegExpExecArray | null;
  while ((sheet = sheetPattern.exec(strFromU8(workbookXml)))) {
    const attrs = parseXmlAttributes(sheet[1]);
    const target = rels.get(attrs['r:id'] || attrs['rId']);
    if (!attrs.name || !target) continue;
    let path = target.startsWith('/') ? target.slice(1) : `xl/${target}`;
    const parts: string[] = [];
    for (const part of path.split('/')) {
      if (!part || part === '.') continue;
      if (part === '..') parts.pop();
      else parts.push(part);
    }
    path = parts.join('/');
    if (!files[path]) throw new Error(`Worksheet file for ${attrs.name} is missing.`);
    paths.set(attrs.name, path);
  }
  return paths;
}

interface OpenXmlRecord {
  attributes: Record<string, string>;
  body: string;
}

function readOpenXmlRecords(xml: string, containerName: string, recordName: string): OpenXmlRecord[] {
  const containerPattern = new RegExp(`<${containerName}\\b[^>]*>([\\s\\S]*?)<\\/${containerName}\\s*>`);
  const container = containerPattern.exec(xml)?.[1] || '';
  const recordPattern = new RegExp(`<${recordName}\\b([^>]*?)(?:\\s*\\/\\s*>|>([\\s\\S]*?)<\\/${recordName}\\s*>)`, 'g');
  const records: OpenXmlRecord[] = [];
  let match: RegExpExecArray | null;
  while ((match = recordPattern.exec(container))) {
    records.push({ attributes: parseXmlAttributes(match[1]), body: match[2] || '' });
  }
  return records;
}

function readOpenXmlChild(xml: string, name: string): OpenXmlRecord | null {
  const pattern = new RegExp(`<${name}\\b([^>]*?)(?:\\s*\\/\\s*>|>([\\s\\S]*?)<\\/${name}\\s*>)`);
  const match = pattern.exec(xml);
  return match ? { attributes: parseXmlAttributes(match[1]), body: match[2] || '' } : null;
}

function readThemeColors(files: Record<string, Uint8Array>): string[] {
  const themeXml = files['xl/theme/theme1.xml'] ? strFromU8(files['xl/theme/theme1.xml']) : '';
  const colorScheme = /<(?:a:)?clrScheme\b[^>]*>([\s\S]*?)<\/(?:a:)?clrScheme\s*>/.exec(themeXml)?.[1] || '';
  const themeNames = ['lt1', 'dk1', 'lt2', 'dk2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6', 'hlink', 'folHlink'];
  return themeNames.map((name) => {
    const colorElement = new RegExp(`<(?:a:)?${name}\\b[^>]*>([\\s\\S]*?)<\\/(?:a:)?${name}\\s*>`).exec(colorScheme)?.[1] || '';
    const color = readOpenXmlChild(colorElement, 'a:srgbClr') || readOpenXmlChild(colorElement, 'a:sysClr');
    const rawColor = color?.attributes.val || color?.attributes.lastClr || '';
    return /^[0-9a-f]{6,8}$/i.test(rawColor) ? `#${rawColor.slice(-6)}` : '';
  });
}

function tintHexColor(color: string, tint: number): string {
  const hex = color.replace('#', '');
  if (!/^[0-9a-f]{6}$/i.test(hex) || !Number.isFinite(tint) || tint === 0) return color;
  const channels = [0, 2, 4].map((offset) => parseInt(hex.slice(offset, offset + 2), 16));
  const adjusted = channels.map((channel) => Math.round(tint < 0 ? channel * (1 + tint) : channel * (1 - tint) + 255 * tint));
  return `#${adjusted.map((channel) => channel.toString(16).padStart(2, '0')).join('')}`;
}

function openXmlColor(attributes: Record<string, string>, themeColors: string[]): string | undefined {
  let color = '';
  if (attributes.rgb) {
    color = `#${attributes.rgb.slice(-6)}`;
  } else if (attributes.theme !== undefined) {
    color = themeColors[Number(attributes.theme)] || '';
  } else if (attributes.indexed !== undefined) {
    const indexedColors = ['#000000', '#ffffff', '#ff0000', '#00ff00', '#0000ff', '#ffff00', '#ff00ff', '#00ffff'];
    color = indexedColors[Number(attributes.indexed)] || '';
  }
  if (!color) return undefined;
  return attributes.tint === undefined ? color : tintHexColor(color, Number(attributes.tint));
}

function getOpenXmlBorderCss(sideXml: string, themeColors: string[]): string | undefined {
  const side = readOpenXmlChild(sideXml, 'left') || null;
  if (!side) return undefined;
  const style = side.attributes.style;
  if (!style || style === 'none') return undefined;
  const widthByStyle: Record<string, string> = {
    hair: '1px', thin: '1px', medium: '2px', thick: '3px',
    mediumDashed: '2px', mediumDashDot: '2px', mediumDashDotDot: '2px',
    dashDot: '1px', dashDotDot: '1px', dashed: '1px', dotted: '1px', double: '3px',
  };
  const lineStyle = style === 'double' ? 'double' : /dash|dot/i.test(style) ? 'dashed' : 'solid';
  const colorTag = readOpenXmlChild(side.body, 'color');
  const color = colorTag ? openXmlColor(colorTag.attributes, themeColors) : undefined;
  return `${widthByStyle[style] || '1px'} ${lineStyle} ${color || '#000000'}`;
}

function styleCssFromOpenXml(
  xf: OpenXmlRecord | undefined,
  fonts: OpenXmlRecord[],
  fills: OpenXmlRecord[],
  borders: OpenXmlRecord[],
  themeColors: string[],
): CSSProperties {
  if (!xf) return {};
  const css: CSSProperties = {};
  const font = fonts[Number(xf.attributes.fontId || 0)];
  const fontColor = font && readOpenXmlChild(font.body, 'color');
  const fontColorValue = fontColor ? openXmlColor(fontColor.attributes, themeColors) : undefined;
  if (fontColorValue) css.color = fontColorValue;
  const fontSize = readOpenXmlChild(font?.body || '', 'sz')?.attributes.val;
  if (fontSize) css.fontSize = `${fontSize}pt`;
  const fontName = readOpenXmlChild(font?.body || '', 'name')?.attributes.val;
  if (fontName) css.fontFamily = `"${fontName.replace(/"/g, '')}", Arial, sans-serif`;
  if (readOpenXmlChild(font?.body || '', 'b')?.attributes.val !== '0') {
    if (readOpenXmlChild(font?.body || '', 'b')) css.fontWeight = 'bold';
  }
  if (readOpenXmlChild(font?.body || '', 'i')?.attributes.val !== '0' && readOpenXmlChild(font?.body || '', 'i')) css.fontStyle = 'italic';
  const textDecorations: string[] = [];
  if (readOpenXmlChild(font?.body || '', 'u')) textDecorations.push('underline');
  if (readOpenXmlChild(font?.body || '', 'strike')) textDecorations.push('line-through');
  if (textDecorations.length) css.textDecoration = textDecorations.join(' ');

  const fill = fills[Number(xf.attributes.fillId || 0)];
  const patternFill = readOpenXmlChild(fill?.body || '', 'patternFill');
  if (patternFill?.attributes.patternType === 'solid') {
    const fillColor = readOpenXmlChild(patternFill.body, 'fgColor') || readOpenXmlChild(patternFill.body, 'bgColor');
    if (fillColor) css.backgroundColor = openXmlColor(fillColor.attributes, themeColors);
  }

  const border = borders[Number(xf.attributes.borderId || 0)];
  if (border) {
    const borderSides = [
      ['left', 'borderLeft'], ['right', 'borderRight'], ['top', 'borderTop'], ['bottom', 'borderBottom'],
    ] as const;
    for (const [sideName, cssName] of borderSides) {
      const side = readOpenXmlChild(border.body, sideName);
      if (side) {
        const sideXml = `<${sideName} ${Object.entries(side.attributes).map(([key, value]) => `${key}="${xmlEscape(value)}"`).join(' ')}>${side.body}</${sideName}>`;
        const borderStyle = getOpenXmlBorderCss(sideXml, themeColors);
        if (borderStyle) css[cssName] = borderStyle;
      }
    }
  }

  const alignment = readOpenXmlChild(xf.body, 'alignment')?.attributes;
  const horizontal = alignment?.horizontal;
  if (horizontal) {
    const horizontalMap: Record<string, CSSProperties['textAlign']> = {
      left: 'left', center: 'center', right: 'right', justify: 'justify', distributed: 'justify', centerContinuous: 'center',
    };
    css.textAlign = horizontalMap[horizontal];
  }
  const vertical = alignment?.vertical;
  if (vertical) css.verticalAlign = vertical === 'center' ? 'middle' : vertical;
  if (alignment?.wrapText === '1') css.whiteSpace = 'pre-wrap';
  if (alignment?.indent && Number(alignment.indent) > 0) css.paddingLeft = `${Number(alignment.indent) * 4 + 8}px`;
  return css;
}

function applyOpenXmlCellStyles(workbook: EwsWorkbook, source: Uint8Array): void {
  try {
    const files = unzipSync(source);
    const stylesXml = files['xl/styles.xml'] ? strFromU8(files['xl/styles.xml']) : '';
    if (!stylesXml) return;
    const fonts = readOpenXmlRecords(stylesXml, 'fonts', 'font');
    const fills = readOpenXmlRecords(stylesXml, 'fills', 'fill');
    const borders = readOpenXmlRecords(stylesXml, 'borders', 'border');
    const cellXfs = readOpenXmlRecords(stylesXml, 'cellXfs', 'xf');
    const themeColors = readThemeColors(files);
    const worksheetPaths = resolveWorksheetPaths(files);
    const styleCache = new Map<number, { __ewsCss: CSSProperties }>();

    for (const [sheetName, path] of worksheetPaths) {
      const sheet = workbook.Sheets[sheetName];
      const sheetXml = files[path] ? strFromU8(files[path]) : '';
      if (!sheet || !sheetXml) continue;
      const cellPattern = /<c\b([^>]*?)(?:\s*\/\s*>|>([\s\S]*?)<\/c\s*>)/g;
      let cellMatch: RegExpExecArray | null;
      while ((cellMatch = cellPattern.exec(sheetXml))) {
        const attributes = parseXmlAttributes(cellMatch[1]);
        const address = attributes.r;
        if (!address) continue;
        const cell = sheet[address] as (XLSX.CellObject & { s?: any }) | undefined;
        if (!cell) continue;
        const styleIndex = Number(attributes.s || 0);
        let style = styleCache.get(styleIndex);
        if (!style) {
          style = {
            __ewsCss: styleCssFromOpenXml(cellXfs[styleIndex], fonts, fills, borders, themeColors),
          };
          styleCache.set(styleIndex, style);
        }
        cell.s = style;
      }
    }
  } catch {
    // Keep the workbook editable if a producer uses unsupported XML formatting.
  }
}

interface XmlCellUpdate {
  address: string;
  input?: string;
  formulaResult?: number;
}

function updateCellTag(original: string | null, update: XmlCellUpdate): string {
  const address = update.address;
  const attributesText = original?.match(/^<c\b([^>]*)\/?\s*>/)?.[1] || '';
  const attributes = parseXmlAttributes(attributesText);
  attributes.r = address;
  delete attributes.t;
  const existingFormula = original?.match(/<f\b([^>]*)>([\s\S]*?)<\/f>|<f\b([^>]*)\/>/);
  let body = original?.match(/^<c\b[^>]*>([\s\S]*?)<\/c>$/)?.[1] || '';

  if (update.input !== undefined) {
    const input = update.input.trim();
    body = body.replace(/<f\b[^>]*>[\s\S]*?<\/f>|<f\b[^>]*\/>|<v\b[^>]*>[\s\S]*?<\/v>|<v\b[^>]*\/>|<is\b[^>]*>[\s\S]*?<\/is>/g, '');
    if (input.startsWith('=')) {
      const result = update.formulaResult === undefined ? '' : String(update.formulaResult);
      body = `<f>${xmlEscape(input.slice(1))}</f><v>${result}</v>`;
      attributes.t = 'n';
    } else if (!input) {
      body = '';
    } else if (input === 'TRUE' || input === 'FALSE') {
      attributes.t = 'b';
      body = `<v>${input === 'TRUE' ? '1' : '0'}</v>`;
    } else if (/^-?(?:\d+\.?\d*|\.\d+)(?:[Ee][+-]?\d+)?$/.test(input)) {
      body = `<v>${String(Number(input))}</v>`;
    } else {
      attributes.t = 'inlineStr';
      const preserveSpace = /^\s|\s$/.test(update.input) ? ' xml:space="preserve"' : '';
      body = `<is><t${preserveSpace}>${xmlEscape(update.input)}</t></is>`;
    }
  } else if (update.formulaResult !== undefined) {
    const oldFormulaBody = existingFormula?.[2];
    if (!existingFormula) return original || `<c r="${address}"/>`;
    body = body.replace(/<v\b[^>]*>[\s\S]*?<\/v>|<v\b[^>]*\/>/g, '');
    body = body.replace(/<\/f>/, `</f><v>${String(update.formulaResult)}</v>`);
    if (!oldFormulaBody && existingFormula[3] !== undefined) {
      body = body.replace(/<f\b([^>]*)\/>/, `<f$1></f><v>${String(update.formulaResult)}</v>`);
    }
    if (attributes.t === 'str' || attributes.t === 'e') delete attributes.t;
  }

  const attributeString = Object.entries(attributes)
    .map(([key, value]) => ` ${key}="${xmlEscape(value)}"`)
    .join('');
  return body ? `<c${attributeString}>${body}</c>` : `<c${attributeString}/>`;
}

function patchWorksheetXml(xml: string, updates: XmlCellUpdate[]): string {
  const sheetDataMatch = /(<sheetData\b[^>]*>)([\s\S]*?)(<\/sheetData>)/.exec(xml);
  if (!sheetDataMatch) throw new Error('A worksheet is missing its cell data section.');
  const rows = new Map<number, string>();
  const rowPattern = /<row\b([^>]*?)\/>|<row\b([^>]*)>([\s\S]*?)<\/row>/g;
  let rowMatch: RegExpExecArray | null;
  while ((rowMatch = rowPattern.exec(sheetDataMatch[2]))) {
    const tag = rowMatch[0];
    const attrs = parseXmlAttributes(rowMatch[1] || rowMatch[2] || '');
    const rowNumber = Number(attrs.r);
    if (Number.isInteger(rowNumber) && rowNumber > 0) rows.set(rowNumber, tag);
  }

  for (const update of updates) {
    const cellAddress = XLSX.utils.decode_cell(update.address);
    const rowNumber = cellAddress.r + 1;
    let rowXml = rows.get(rowNumber) || `<row r="${rowNumber}"></row>`;
    const rowOpening = /^<row\b([^>]*?)(?:\/>|>)/.exec(rowXml);
    const rowAttrs = rowOpening?.[1] || '';
    const rowBodyMatch = rowXml.match(/^<row\b[^>]*>([\s\S]*?)<\/row>$/);
    let rowBody = rowBodyMatch?.[1] || '';
    const escapedAddress = update.address.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const cellPattern = new RegExp(`<c\\b(?=[^>]*\\br="${escapedAddress}")[^>]*/>|<c\\b(?=[^>]*\\br="${escapedAddress}")[^>]*>([\\s\\S]*?)<\\/c>`, 'g');
    const original = cellPattern.exec(rowBody)?.[0] || null;
    const updated = updateCellTag(original, update);
    if (original) {
      rowBody = rowBody.replace(original, updated);
    } else {
      const cells = [...rowBody.matchAll(/<c\b[^>]*\br="([^"]+)"[^>]*>(?:[\s\S]*?<\/c>)?|<c\b[^>]*\br="([^"]+)"[^>]*\/>/g)];
      const nextCell = cells.find((match) => XLSX.utils.decode_cell(match[1] || match[2]).c > cellAddress.c);
      if (nextCell?.index !== undefined) rowBody = rowBody.slice(0, nextCell.index) + updated + rowBody.slice(nextCell.index);
      else rowBody += updated;
    }
    rows.set(rowNumber, `<row${rowAttrs}>${rowBody}</row>`);
  }

  const sortedRows = [...rows.entries()].sort((left, right) => left[0] - right[0]).map(([, value]) => value).join('');
  return xml.slice(0, sheetDataMatch.index) + sheetDataMatch[1] + sortedRows + sheetDataMatch[3] + xml.slice(sheetDataMatch.index + sheetDataMatch[0].length);
}

function setRecalculationOnOpen(xml: string): string {
  const calcPattern = /<calcPr\b([^>]*)\/?\s*>/;
  if (calcPattern.test(xml)) {
    return xml.replace(calcPattern, (tag) => {
      const attrsText = tag.replace(/^<calcPr\b|\/?\s*>$/g, '');
      const attrs = parseXmlAttributes(attrsText);
      attrs.calcMode = 'auto';
      attrs.fullCalcOnLoad = '1';
      attrs.forceFullCalc = '1';
      return `<calcPr${Object.entries(attrs).map(([key, value]) => ` ${key}="${xmlEscape(value)}"`).join('')}/>`;
    });
  }
  return xml.replace('</workbook>', '<calcPr calcMode="auto" fullCalcOnLoad="1" forceFullCalc="1"/></workbook>');
}

export function patchEwsWorkbook(
  originalBytes: Uint8Array,
  workbook: EwsWorkbook,
  edits: EwsWorkbookEdits,
): Uint8Array {
  validateZipSize(originalBytes);
  const files = unzipSync(originalBytes);
  const worksheetPaths = resolveWorksheetPaths(files);
  const updatesBySheet = new Map<string, XmlCellUpdate[]>();

  const formulaResultsByCell = new Map(edits.formulaResults.map((result) => [`${result.sheetName}!${result.address}`, result.value]));
  for (const edit of edits.edits) {
    const sheetUpdates = updatesBySheet.get(edit.sheetName) || [];
    sheetUpdates.push({
      address: edit.address,
      input: edit.input,
      formulaResult: formulaResultsByCell.get(`${edit.sheetName}!${edit.address}`),
    });
    updatesBySheet.set(edit.sheetName, sheetUpdates);
  }
  for (const result of edits.formulaResults) {
    const sheetUpdates = updatesBySheet.get(result.sheetName) || [];
    if (!edits.edits.some((edit) => edit.sheetName === result.sheetName && edit.address === result.address)) {
      sheetUpdates.push({ address: result.address, formulaResult: result.value });
    }
    updatesBySheet.set(result.sheetName, sheetUpdates);
  }

  for (const [sheetName, updates] of updatesBySheet) {
    const path = worksheetPaths.get(sheetName);
    if (!path || !files[path]) throw new Error(`Worksheet ${sheetName} could not be saved.`);
    files[path] = strToU8(patchWorksheetXml(strFromU8(files[path]), updates));
  }

  if (edits.formulaResults.length > 0 || edits.edits.some((edit) => edit.input.trim().startsWith('='))) {
    files['xl/workbook.xml'] = strToU8(setRecalculationOnOpen(strFromU8(files['xl/workbook.xml'])));
  }
  return zipSync(files, { level: 6 });
}

export function getCellInputValue(cell: XLSX.CellObject | undefined): string {
  if (!cell) return '';
  if (cell.f) return `=${cell.f}`;
  if (cell.v === null || cell.v === undefined) return '';
  return String(cell.v);
}

export function getCellDisplayValue(cell: XLSX.CellObject | undefined): string {
  if (!cell || cell.v === null || cell.v === undefined || cell.v === '') return '';
  if (cell.t === 'e') return String(cell.w || cell.v);
  if (cell.w && !cell.f) return String(cell.w);
  try {
    return cell.z ? XLSX.SSF.format(cell.z, cell.v) : String(cell.v);
  } catch {
    return String(cell.v);
  }
}

export function getColumnLabel(columnNumber: number): string {
  let number = columnNumber;
  let label = '';
  while (number > 0) {
    const remainder = (number - 1) % 26;
    label = String.fromCharCode(65 + remainder) + label;
    number = Math.floor((number - 1) / 26);
  }
  return label;
}

export function getAddress(rowNumber: number, columnNumber: number): string {
  return `${getColumnLabel(columnNumber)}${rowNumber}`;
}

export function getCellStyle(cell: XLSX.CellObject | undefined): CSSProperties {
  const style = (cell as any)?.s;
  if (style?.__ewsCss) return style.__ewsCss as CSSProperties;
  const color = style?.fgColor?.rgb || style?.bgColor?.rgb;
  const backgroundColor = typeof color === 'string'
    ? `#${color.length === 8 ? color.slice(-6) : color}`
    : undefined;
  return {
    backgroundColor: style?.patternType === 'solid' ? backgroundColor : undefined,
  };
}

export function getUsedBounds(workbook: EwsWorkbook, sheetName: string): { rows: number; columns: number } {
  const sheet = workbook.Sheets[sheetName];
  const used = sheet?.['!ref'] ? XLSX.utils.decode_range(sheet['!ref']) : { s: { r: 0, c: 0 }, e: { r: 0, c: 0 } };
  let lastDataRow = 0;
  for (const [address, unknownCell] of Object.entries(sheet || {})) {
    if (address.startsWith('!')) continue;
    const cell = unknownCell as XLSX.CellObject;
    if (cell?.v !== undefined || cell?.f) lastDataRow = Math.max(lastDataRow, XLSX.utils.decode_cell(address).r + 1);
  }
  const merges = sheet?.['!merges'] || [];
  const lastMergedRow = merges.reduce((max, merge) => Math.max(max, merge.e.r + 1), 0);
  return {
    rows: Math.min(5_000, Math.max(25, lastDataRow + 12, lastMergedRow)),
    columns: Math.min(60, Math.max(1, used.e.c + 1)),
  };
}

export function getCellMerges(workbook: EwsWorkbook, sheetName: string): Map<string, { rowSpan: number; colSpan: number } | null> {
  const result = new Map<string, { rowSpan: number; colSpan: number } | null>();
  const merges = workbook.Sheets[sheetName]?.['!merges'] || [];
  for (const merge of merges) {
    const origin = XLSX.utils.encode_cell(merge.s);
    result.set(origin, { rowSpan: merge.e.r - merge.s.r + 1, colSpan: merge.e.c - merge.s.c + 1 });
    for (let row = merge.s.r; row <= merge.e.r; row += 1) {
      for (let column = merge.s.c; column <= merge.e.c; column += 1) {
        const address = XLSX.utils.encode_cell({ r: row, c: column });
        if (address !== origin) result.set(address, null);
      }
    }
  }
  return result;
}
