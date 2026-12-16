/**
 * Lossless read/write for the job tracker CSV.
 *
 * Parsing keeps every field's text exactly as stored (after RFC 4180 unescaping), and the
 * writer re-quotes only where QUOTE_MINIMAL requires it, so an untouched file round-trips
 * byte-for-byte. Writes go to a temp file in the same directory and are renamed into place.
 */
import { chmodSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { randomBytes } from "node:crypto";

type Eol = "\n" | "\r\n";

/** Parse RFC 4180 CSV. Detects the record terminator (first one outside quotes) and whether the text ends with one. */
export function readCsvRaw(text: string): { rows: string[][]; eol: Eol; trailingEol: boolean } {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let atFieldStart = true;
  let partial = false; // true when the last record has no terminator yet
  let eol: Eol | null = null;
  let i = 0;

  while (i < text.length) {
    const ch = text[i]!;

    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"'; // escaped quote
          i += 2;
          continue;
        }
        inQuotes = false;
        i++;
        continue;
      }
      field += ch; // commas and newlines are data inside quotes
      i++;
      continue;
    }

    if (ch === '"' && atFieldStart) {
      inQuotes = true;
      atFieldStart = false;
      partial = true;
      i++;
      continue;
    }
    if (ch === ",") {
      row.push(field);
      field = "";
      atFieldStart = true;
      partial = true;
      i++;
      continue;
    }
    // Record terminators are CRLF or LF; a lone CR is treated as ordinary field data.
    if (ch === "\n" || (ch === "\r" && text[i + 1] === "\n")) {
      const term: Eol = ch === "\r" ? "\r\n" : "\n";
      eol ??= term;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      atFieldStart = true;
      partial = false;
      i += term === "\r\n" ? 2 : 1;
      continue;
    }
    field += ch;
    atFieldStart = false;
    partial = true;
    i++;
  }

  if (partial) {
    row.push(field);
    rows.push(row);
  }
  return {
    rows,
    eol: eol ?? "\n",
    trailingEol: rows.length > 0 && !partial,
  };
}

/** QUOTE_MINIMAL: quote only fields containing a comma, double quote, CR or LF; double inner quotes. */
function quoteField(f: string): string {
  return /[,"\r\n]/.test(f) ? `"${f.replace(/"/g, '""')}"` : f;
}

/** Inverse of readCsvRaw. A single empty field is written as a blank line, matching how blank lines are read. */
export function writeCsvRaw(rows: string[][], eol: Eol, trailingEol: boolean): string {
  const lines = rows.map((r) => (r.length === 1 && r[0] === "" ? "" : r.map(quoteField).join(",")));
  return lines.join(eol) + (trailingEol && lines.length > 0 ? eol : "");
}

/** Write via temp file in the same directory, then rename over the target (atomic on the same filesystem). */
function writeAtomic(file: string, content: string): void {
  const tmp = join(dirname(file), `.${basename(file)}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
  writeFileSync(tmp, content, "utf8");
  chmodSync(tmp, statSync(file).mode & 0o777);
  renameSync(tmp, file);
}

/** Set a cell, padding short rows with empty fields. */
function setCell(row: string[], index: number, value: string): void {
  while (row.length <= index) row.push("");
  row[index] = value;
}

function columnIndex(header: string[], name: string): number {
  const i = header.indexOf(name);
  if (i < 0) throw new Error(`tracker CSV has no "${name}" column`);
  return i;
}

/**
 * Update the first data row for which `match` returns true.
 * Sets `status` if given and appends `note` to the notes column. Returns false (and writes nothing) if no row matches.
 */
export function updateTrackerRow(
  file: string,
  match: (row: Record<string, string>) => boolean,
  patch: { status?: string; note?: string },
  today: string,
): boolean {
  const { rows, eol, trailingEol } = readCsvRaw(readFileSync(file, "utf8"));
  if (rows.length < 2) return false;
  const header = rows[0]!;

  for (let r = 1; r < rows.length; r++) {
    const row = rows[r]!;
    const record: Record<string, string> = {};
    header.forEach((h, c) => (record[h] = row[c] ?? ""));
    if (!match(record)) continue;

    if (patch.status !== undefined) setCell(row, columnIndex(header, "status"), patch.status);
    if (patch.note) {
      const ni = columnIndex(header, "notes");
      const existing = row[ni] ?? "";
      setCell(row, ni, existing ? `${existing} | ${today}: ${patch.note}` : `${today}: ${patch.note}`);
    }
    writeAtomic(file, writeCsvRaw(rows, eol, trailingEol));
    return true;
  }
  return false;
}

/** Remove rows matching the selected application and preserve the tracker header and record format. */
export function removeTrackerRows(file: string, match: (row: Record<string, string>) => boolean): void {
  const { rows, eol, trailingEol } = readCsvRaw(readFileSync(file, "utf8"));
  const [header, ...body] = rows;
  if (!header) return;
  const kept = body.filter((row) => !match(Object.fromEntries(header.map((name, index) => [name.trim(), (row[index] ?? "").trim()]))));
  if (kept.length !== body.length) writeAtomic(file, writeCsvRaw([header, ...kept], eol, trailingEol));
}

/** Append a row in header order. Columns not present in `values` are left empty; unknown keys throw. */
export function appendTrackerRow(file: string, values: Record<string, string>): void {
  try { statSync(file); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    mkdirSync(dirname(file), { recursive: true });
    const header = ["date", "company", "sector", "role", "role_type", "channel", "status", "contact_person",
      "fit_rating", "notes", "cv_file", "cover_letter_file", "source"];
    for (const key of Object.keys(values)) if (!header.includes(key)) throw new Error(`unknown tracker column "${key}"`);
    try {
      writeFileSync(file, writeCsvRaw([header, header.map((field) => values[field] ?? "")], "\n", true), { flag: "wx", mode: 0o600 });
      return;
    } catch (writeError) {
      if ((writeError as NodeJS.ErrnoException).code !== "EEXIST") throw writeError;
    }
  }
  const { rows, eol, trailingEol } = readCsvRaw(readFileSync(file, "utf8"));
  if (rows.length === 0) throw new Error("tracker CSV has no header row");
  const header = rows[0]!;

  for (const key of Object.keys(values)) {
    if (!header.includes(key)) throw new Error(`unknown tracker column "${key}"`);
  }
  rows.push(header.map((h) => (Object.hasOwn(values, h) ? values[h]! : "")));
  writeAtomic(file, writeCsvRaw(rows, eol, trailingEol));
}

/** Overwrite named columns on the first matching row (manual edits from the dashboard). Returns false if none matched. */
export function setTrackerFields(file: string, match: (row: Record<string, string>) => boolean, fields: Record<string, string>): boolean {
  const { rows, eol, trailingEol } = readCsvRaw(readFileSync(file, "utf8"));
  const header = rows[0];
  if (!header) return false;
  for (const key of Object.keys(fields)) columnIndex(header, key);
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r]!;
    const record: Record<string, string> = {};
    header.forEach((h, c) => (record[h] = row[c] ?? ""));
    if (!match(record)) continue;
    for (const [key, value] of Object.entries(fields)) setCell(row, columnIndex(header, key), value);
    writeAtomic(file, writeCsvRaw(rows, eol, trailingEol));
    return true;
  }
  return false;
}
