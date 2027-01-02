export interface TuiPreviewCellLike {
  readonly ch?: string;
  readonly char?: number;
  readonly width?: number;
}

export interface TuiPreviewLineLike {
  readonly text?: string;
  readonly cells?: readonly (TuiPreviewCellLike | string)[];
}

export type TuiPreviewRowLike = TuiPreviewLineLike | readonly (TuiPreviewCellLike | string)[] | string | undefined;

export interface TuiPreviewBufferLike {
  readonly cols?: number;
  readonly rows?: number;
  readonly lines?: readonly TuiPreviewRowLike[];
}

export interface TuiPreviewCanvasOptions {
  readonly themeBg?: string;
  readonly themeFg?: string;
  readonly fontSize?: number;
  readonly maxRows?: number;
  readonly widthPx?: number;
  readonly heightPx?: number;
}

function cellToText(cell: TuiPreviewCellLike | string): string {
  if (typeof cell === 'string') return cell;
  if (typeof cell?.width === 'number' && cell.width === 0) return '';
  if (typeof cell?.ch === 'string') return cell.ch;
  if (typeof cell?.char === 'number' && cell.char >= 0 && cell.char <= 0x10ffff) {
    return cell.char === 0 ? ' ' : String.fromCodePoint(cell.char);
  }
  return ' ';
}

function cellsToPlainText(cells: readonly (TuiPreviewCellLike | string)[]): string {
  return cells.map(cellToText).join('');
}

function rowToPlainText(row: TuiPreviewRowLike): string {
  if (!row) return '';
  if (typeof row === 'string') return row;
  if (Array.isArray(row)) return cellsToPlainText(row);
  if (typeof (row as TuiPreviewLineLike).text === 'string') return (row as TuiPreviewLineLike).text!;
  if (Array.isArray((row as TuiPreviewLineLike).cells)) {
    return cellsToPlainText((row as TuiPreviewLineLike).cells!);
  }
  return '';
}

export function paintTuiBufferPreviewToCanvas(
  canvas: HTMLCanvasElement,
  buffer: TuiPreviewBufferLike | null | undefined,
  options: TuiPreviewCanvasOptions = {},
): boolean {
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return false;
  }
  const fontSize = Math.max(8, Math.round(options.fontSize ?? 12));
  const lineHeight = Math.round(fontSize * 1.32);
  const cols = Math.max(40, buffer?.cols || 80);
  const maxRows = Math.max(1, options.maxRows ?? Math.max(16, buffer?.rows || 24));
  const width = Math.max(1, Math.round(options.widthPx ?? Math.min(1200, Math.ceil(cols * fontSize * 0.62 + 16))));
  const height = Math.max(1, Math.round(options.heightPx ?? (maxRows * lineHeight + 16)));
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  ctx.fillStyle = options.themeBg || '#0b0f17';
  ctx.fillRect(0, 0, width, height);
  const lines = buffer?.lines ?? [];
  if (lines.length === 0) {
    return true;
  }
  const slice = lines.length > maxRows ? lines.slice(lines.length - maxRows) : lines;
  ctx.fillStyle = options.themeFg || '#d8e0ea';
  ctx.font = `${fontSize}px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace`;
  ctx.textBaseline = 'top';
  for (let i = 0; i < slice.length; i += 1) {
    const text = rowToPlainText(slice[i]);
    if (text.length > 0) {
      ctx.fillText(text, 8, 8 + i * lineHeight, Math.max(1, width - 16));
    }
  }
  return true;
}
