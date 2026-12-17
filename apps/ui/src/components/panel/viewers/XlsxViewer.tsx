import { useEffect, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import ExcelJS from "exceljs";
import { Tabs as TabsPrimitive } from "radix-ui";
import { readBinaryFile } from "../../../lib/files";
import { errorMessage } from "../../../lib/transport";
import { Button } from "../../ui/Button";
import { ViewerState, ViewerToolbar, useZoom } from "./ViewerToolbar";

const MAX_ROWS = 5_000;
const MAX_COLS = 200;
const MIN_COL_WIDTH = 72;
const MAX_COL_WIDTH = 300;

type CellAlign = "left" | "center" | "right";

interface CellData {
  text: string;
  align?: CellAlign;
  bold?: boolean;
  italic?: boolean;
}

interface SheetRow {
  rowNumber: number;
  cells: CellData[];
}

interface Sheet {
  name: string;
  rows: SheetRow[];
  colWidths: number[];
  totalRows: number;
  maxCols: number;
  highlightFirstRow: boolean;
}

function columnLabel(index: number): string {
  let n = index + 1;
  let label = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    label = String.fromCharCode(65 + rem) + label;
    n = Math.floor((n - 1) / 26);
  }
  return label;
}

function clampWidth(px: number): number {
  return Math.max(MIN_COL_WIDTH, Math.min(MAX_COL_WIDTH, Math.round(px)));
}

function estimateColumnWidths(rows: SheetRow[], maxCols: number, explicit?: (number | undefined)[]): number[] {
  const widths = new Array<number>(maxCols).fill(MIN_COL_WIDTH);
  const sampleCount = Math.min(rows.length, 200);
  for (let col = 0; col < maxCols; col += 1) {
    const fromSheet = explicit?.[col];
    if (typeof fromSheet === "number" && fromSheet > 0) {
      widths[col] = clampWidth(fromSheet * 7.6 + 22);
      continue;
    }
    let maxLen = 4;
    for (let r = 0; r < sampleCount; r += 1) {
      const len = rows[r]?.cells[col]?.text.length ?? 0;
      if (len > maxLen) maxLen = len;
    }
    widths[col] = clampWidth(maxLen * 7.4 + 24);
  }
  return widths;
}

function formatDate(date: Date): string {
  if (Number.isNaN(date.getTime())) return "";
  const iso = date.toISOString();
  return iso.endsWith("T00:00:00.000Z") ? iso.slice(0, 10) : iso.replace("T", " ").replace(/\.\d{3}Z$/, "Z");
}

function formatCellValue(value: ExcelJS.CellValue): { text: string; numeric: boolean } {
  if (value == null) return { text: "", numeric: false };
  if (typeof value === "number") return { text: String(value), numeric: true };
  if (typeof value === "string" || typeof value === "boolean") {
    return { text: String(value), numeric: false };
  }
  if (value instanceof Date) {
    return { text: formatDate(value), numeric: false };
  }
  if (typeof value === "object") {
    if ("richText" in value && Array.isArray(value.richText)) {
      return { text: value.richText.map((part) => part.text).join(""), numeric: false };
    }
    if ("text" in value && typeof value.text === "string") {
      return { text: value.text, numeric: false };
    }
    if ("result" in value) {
      return formatCellValue(value.result as ExcelJS.CellValue);
    }
    if ("error" in value && typeof value.error === "string") {
      return { text: value.error, numeric: false };
    }
  }
  return { text: String(value), numeric: false };
}

function resolveAlignment(horizontal: string | undefined, numeric: boolean): CellAlign | undefined {
  if (horizontal === "right") return "right";
  if (horizontal === "center" || horizontal === "centerContinuous") return "center";
  if (horizontal === "left") return "left";
  return numeric ? "right" : undefined;
}

async function parseWorkbook(buffer: ArrayBuffer): Promise<Sheet[]> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);

  return workbook.worksheets.map((worksheet) => {
    const rows: SheetRow[] = [];
    let totalRows = 0;
    let maxCols = 0;
    const sheetColBound = Math.min(worksheet.columnCount || MAX_COLS, MAX_COLS);

    worksheet.eachRow({ includeEmpty: false }, (row) => {
      const colLimit = Math.min(Math.max(sheetColBound, row.cellCount), MAX_COLS);
      const cells: CellData[] = [];
      let lastNonEmpty = 0;
      for (let col = 1; col <= colLimit; col += 1) {
        const cell = row.getCell(col);
        const formatted = formatCellValue(cell.value);
        if (formatted.text) lastNonEmpty = col;
        const align = resolveAlignment(cell.alignment?.horizontal, formatted.numeric);
        cells.push({
          text: formatted.text,
          align,
          bold: cell.font?.bold ? true : undefined,
          italic: cell.font?.italic ? true : undefined,
        });
      }
      if (lastNonEmpty === 0) return;
      const trimmedCells = cells.slice(0, lastNonEmpty);
      totalRows += 1;
      if (trimmedCells.length > maxCols) maxCols = trimmedCells.length;
      if (rows.length < MAX_ROWS) {
        rows.push({ rowNumber: row.number, cells: trimmedCells });
      }
    });

    const explicitWidths: (number | undefined)[] = [];
    for (let col = 1; col <= maxCols; col += 1) {
      explicitWidths.push(worksheet.getColumn(col).width);
    }
    const firstRowHasExplicitBold = rows[0]?.cells.some((c) => c.bold) ?? false;

    return {
      name: worksheet.name,
      rows,
      colWidths: estimateColumnWidths(rows, maxCols, explicitWidths),
      totalRows,
      maxCols,
      highlightFirstRow: !firstRowHasExplicitBold,
    };
  });
}

export function XlsxViewer({ path }: { path: string }) {
  "use no memo";
  const [sheets, setSheets] = useState<Sheet[] | null>(null);
  const [active, setActive] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const zoom = useZoom(0.6, 2, 0.1);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    setSheets(null);
    setError(null);
    readBinaryFile(path)
      .then((buffer) => parseWorkbook(buffer))
      .then(
        (parsed) => {
          if (cancelled) return;
          setSheets(parsed);
          setActive(0);
        },
        (e) => {
          if (!cancelled) setError(errorMessage(e));
        }
      );
    return () => {
      cancelled = true;
    };
  }, [path]);

  const sheet = sheets?.[active];
  const rowHeight = Math.max(24, Math.round(28 * zoom.zoom));
  const fontSize = Math.round(13 * zoom.zoom);
  const maxCols = sheet?.maxCols ?? 0;
  const colSpan = maxCols + 1;
  const rowNumWidth = Math.max(
    44,
    Math.round((String(sheet?.rows[sheet.rows.length - 1]?.rowNumber ?? 1).length * 8 + 20) * zoom.zoom),
  );

  const virtualizer = useVirtualizer({
    count: sheet?.rows.length ?? 0,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => rowHeight,
    overscan: 15,
  });

  useEffect(() => virtualizer.measure(), [rowHeight, active, virtualizer]);

  const items = virtualizer.getVirtualItems();
  const top = items[0]?.start ?? 0;
  const bottom = items.length ? Math.max(0, virtualizer.getTotalSize() - items[items.length - 1].end) : 0;
  const totalColWidth = sheet ? sheet.colWidths.reduce((sum, w) => sum + Math.round(w * zoom.zoom), 0) : 0;

  return (
    <>
      <ViewerToolbar
        path={path}
        meta={
          sheet
            ? `${sheet.totalRows.toLocaleString()} row${sheet.totalRows === 1 ? "" : "s"}${maxCols > 0 ? `, ${maxCols} col${maxCols === 1 ? "" : "s"}` : ""}`
            : undefined
        }
        zoom={sheets ? zoom : undefined}
      />
      <ViewerState loading={!sheets && !error} error={error} label="Loading spreadsheet…" />
      {sheets && (
        <div ref={scrollRef} className="sheet selectable" style={{ overflowX: "auto" }} role="tabpanel">
          {sheet && sheet.totalRows > sheet.rows.length && (
            <div className="sheet-note">
              Showing first {sheet.rows.length.toLocaleString()} of {sheet.totalRows.toLocaleString()} rows
            </div>
          )}
          {sheet?.rows.length && maxCols > 0 ? (
            <table style={{ fontSize, width: rowNumWidth + totalColWidth, minWidth: "100%" }}>
              <colgroup>
                <col style={{ width: rowNumWidth }} />
                {sheet.colWidths.map((w, i) => (
                  <col key={i} style={{ width: Math.round(w * zoom.zoom) }} />
                ))}
              </colgroup>
              <thead>
                <tr>
                  <th aria-label="Row number" />
                  {sheet.colWidths.map((_, i) => (
                    <th key={i} scope="col">
                      {columnLabel(i)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {top > 0 && (
                  <tr className="sheet-spacer" style={{ height: top }} aria-hidden="true">
                    <td colSpan={colSpan} />
                  </tr>
                )}
                {items.map((item) => {
                  const row = sheet.rows[item.index];
                  const isHeader = item.index === 0 && sheet.highlightFirstRow;
                  return (
                    <tr
                      key={item.key}
                      ref={virtualizer.measureElement}
                      data-index={item.index}
                      style={{ minHeight: rowHeight }}
                      data-header={isHeader ? "true" : undefined}
                    >
                      <td className="sheet-rn">{row.rowNumber}</td>
                      {sheet.colWidths.map((_, colIdx) => {
                        const cell = row.cells[colIdx];
                        const text = cell?.text ?? "";
                        return (
                          <td
                            key={colIdx}
                            title={text || undefined}
                            data-align={cell?.align}
                            data-bold={cell?.bold ? "true" : undefined}
                            data-italic={cell?.italic ? "true" : undefined}
                          >
                            {text}
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
                {bottom > 0 && (
                  <tr className="sheet-spacer" style={{ height: bottom }} aria-hidden="true">
                    <td colSpan={colSpan} />
                  </tr>
                )}
              </tbody>
            </table>
          ) : (
            <p className="empty">No data in this sheet</p>
          )}
        </div>
      )}
      {sheets && sheets.length > 1 && (
        <TabsPrimitive.Root
          value={String(active)}
          onValueChange={(v) => {
            setActive(Number(v));
            if (scrollRef.current) {
              scrollRef.current.scrollTop = 0;
            }
          }}
          asChild
        >
          <TabsPrimitive.List className="sheet-tabs" aria-label="Sheets">
            {sheets.map((s, i) => (
              <TabsPrimitive.Trigger key={`${s.name}-${i}`} value={String(i)} asChild>
                <Button size="xs" active={i === active}>
                  {s.name}
                </Button>
              </TabsPrimitive.Trigger>
            ))}
          </TabsPrimitive.List>
        </TabsPrimitive.Root>
      )}
    </>
  );
}
