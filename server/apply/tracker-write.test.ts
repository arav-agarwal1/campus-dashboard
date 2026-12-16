import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendTrackerRow, readCsvRaw, removeTrackerRows, updateTrackerRow, writeCsvRaw } from "./tracker-write";

// Optional: point TRACKER_CSV at a real tracker to also run the tests against a copy of it.
// Without it, a small synthetic tracker is used. Every mutating test works on a temp copy.
const SOURCE = process.env.TRACKER_CSV ?? "";
const HAS_SOURCE = SOURCE !== "" && existsSync(SOURCE);
const TODAY = "2026-12-07";

test("creates a new tracker when saving the first application in a fresh install", () => {
  const folder = mkdtempSync(join(tmpdir(), "tracker-first-"));
  try {
    const file = join(folder, "nested", "job_search_tracker.csv");
    appendTrackerRow(file, { date: TODAY, company: "New Co", role: "Intern", status: "held", source: "https://example.test/123" });
    const { rows } = readCsvRaw(readFileSync(file, "utf8"));
    expect(rows.length).toBe(2);
    expect(rows[1]?.[rows[0]!.indexOf("status")]).toBe("held");
    expect(rows[1]?.[rows[0]!.indexOf("source")]).toBe("https://example.test/123");
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

let dir: string;
let copy: string;
let sourceAtStart: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "tracker-write-test-"));
  copy = join(dir, "job_search_tracker.csv");
  if (HAS_SOURCE) {
    copyFileSync(SOURCE, copy);
    sourceAtStart = readFileSync(SOURCE, "utf8");
  } else {
    writeFileSync(
      copy,
      "date,company,role,status,notes\r\n2026-01-05,Sample Co,Intern,applied,first note\r\n2026-01-06,\"Quoted, Inc.\",Analyst,drafted,\r\n",
    );
  }
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

const roundTrip = (text: string) => {
  const { rows, eol, trailingEol } = readCsvRaw(text);
  return writeCsvRaw(rows, eol, trailingEol);
};

const records = (text: string) => {
  const { rows } = readCsvRaw(text);
  const [header, ...data] = rows;
  return data.map((r) => Object.fromEntries(header!.map((h, i) => [h, r[i] ?? ""])));
};

describe("round-trip", () => {
  test("the tracker copy round-trips byte-for-byte", () => {
    const text = readFileSync(copy, "utf8");
    expect(roundTrip(text)).toBe(text);
    expect(readCsvRaw(text).eol).toBe("\r\n");
    expect(readCsvRaw(text).trailingEol).toBe(true);
    expect(readCsvRaw(text).rows[0]![0]).toBe("date");
  });

  test("quoted commas, escaped quotes, embedded newlines, LF endings and no trailing EOL", () => {
    const text = 'a,b,c\n1,"x, y","say ""hi"""\n2,"line1\nline2",\n3,,z';
    const parsed = readCsvRaw(text);
    expect(parsed.eol).toBe("\n");
    expect(parsed.trailingEol).toBe(false);
    expect(parsed.rows[1]).toEqual(["1", "x, y", 'say "hi"']);
    expect(parsed.rows[2]).toEqual(["2", "line1\nline2", ""]);
    expect(roundTrip(text)).toBe(text);
  });

  test("blank lines and CRLF with embedded LF inside quotes are preserved", () => {
    const text = 'h1,h2\r\n"a\nb",c\r\n\r\nlast,row\r\n';
    expect(readCsvRaw(text).eol).toBe("\r\n");
    expect(roundTrip(text)).toBe(text);
  });

  test("writer quotes only fields containing comma, quote, CR or LF", () => {
    expect(writeCsvRaw([["plain", "a,b", 'q"q', "x\ry", ""]], "\n", false)).toBe('plain,"a,b","q""q","x\ry",');
  });
});

describe("updateTrackerRow", () => {
  test("updates only the first matching row: status set, note appended", () => {
    appendTrackerRow(copy, { company: "Other Test Co", role: "Analyst", status: "applied", notes: "existing note" });
    appendTrackerRow(copy, { company: "Other Test Co", role: "Analyst 2", status: "applied", notes: "second" });
    const before = records(readFileSync(copy, "utf8"));

    const changed = updateTrackerRow(
      copy,
      (r) => r.company === "Other Test Co",
      { status: "interview", note: "Phone screen booked" },
      TODAY,
    );
    expect(changed).toBe(true);

    const after = records(readFileSync(copy, "utf8"));
    expect(after.length).toBe(before.length);
    const idx = before.findIndex((r) => r.company === "Other Test Co");
    expect(after[idx]!.status).toBe("interview");
    expect(after[idx]!.notes).toBe(`existing note | ${TODAY}: Phone screen booked`);
    // Every other row, including the second "Other Test Co", is unchanged.
    after.forEach((r, i) => {
      if (i !== idx) expect(r).toEqual(before[i]!);
    });
  });

  test("notes start with just `today: note` when the notes column is empty", () => {
    appendTrackerRow(copy, { company: "Empty Notes Co", role: "SWE", status: "drafted" });
    expect(updateTrackerRow(copy, (r) => r.company === "Empty Notes Co", { note: "Applied via portal" }, TODAY)).toBe(true);
    const row = records(readFileSync(copy, "utf8")).find((r) => r.company === "Empty Notes Co")!;
    expect(row.notes).toBe(`${TODAY}: Applied via portal`);
    expect(row.status).toBe("drafted"); // untouched when no status patch
  });

  test("returns false and leaves the file byte-identical when nothing matches", () => {
    const before = readFileSync(copy, "utf8");
    expect(updateTrackerRow(copy, (r) => r.company === "No Such Company", { status: "rejected" }, TODAY)).toBe(false);
    expect(readFileSync(copy, "utf8")).toBe(before);
  });
});

describe("removeTrackerRows", () => {
  test("removes the selected posting and keeps a same-title posting at another location", () => {
    const path = join(dir, "delete-tracker.csv");
    const header = "date,company,role,source,notes\r\n";
    const atlanta = '2026-01-05,"Example, Inc.",Intern,https://example.com/atl,"First note\nSecond note"\r\n';
    const boston = '2026-01-05,"Example, Inc.",Intern,https://example.com/bos,Pending\r\n';
    writeFileSync(path, header + atlanta + boston);
    removeTrackerRows(path, (row) => row.source === "https://example.com/atl");
    expect(readFileSync(path, "utf8")).toBe(header + boston);
  });
});

describe("appendTrackerRow", () => {
  test("appends in header order, leaves missing columns empty, keeps prior bytes intact", () => {
    const before = readFileSync(copy, "utf8");
    const header = readCsvRaw(before).rows[0]!;

    appendTrackerRow(copy, { date: TODAY, company: "Append Co, Inc.", role: 'Engineer "II"', status: "drafted" });

    const after = readFileSync(copy, "utf8");
    expect(after.startsWith(before)).toBe(true);
    const newRow = readCsvRaw(after).rows.at(-1)!;
    expect(newRow.length).toBe(header.length);
    expect(newRow[header.indexOf("company")]).toBe("Append Co, Inc.");
    expect(newRow[header.indexOf("role")]).toBe('Engineer "II"');
    expect(newRow[header.indexOf("status")]).toBe("drafted");
    expect(newRow[header.indexOf("notes")]).toBe("");
    expect(after.endsWith("\r\n")).toBe(true);
  });

  test("rejects unknown columns without writing", () => {
    const before = readFileSync(copy, "utf8");
    expect(() => appendTrackerRow(copy, { bogus: "x" })).toThrow(/unknown tracker column/);
    expect(readFileSync(copy, "utf8")).toBe(before);
  });

  test.skipIf(!HAS_SOURCE)("the original live tracker is never modified by these tests", () => {
    expect(readFileSync(SOURCE, "utf8")).toBe(sourceAtStart);
  });
});
