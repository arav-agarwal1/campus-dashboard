/**
 * Resumes and cover letters, PDF only.
 *
 * - tidyBuildFiles: LaTeX leaves .aux/.log/.out (and ATS .txt extractions) next to every PDF. They move into a
 *   hidden `.build/` folder beside them, so cv/ and cover_letters/ show only .tex sources and PDFs.
 * - syncLibrary: `<job search dir>/Application PDFs/<Company> - <Role>/` holds upload-ready copies named
 *   "<First Last> Resume.pdf" and "<First Last> Cover Letter.pdf" for every tracked application. Rebuilt from the
 *   tracker, so it stays organized as applications are added, renamed or deleted.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
import { config } from "./config";
import { readTracker } from "./connectors/jobs";
import { loadApplicant } from "./apply/profile";

const BUILD_EXT = new Set([".aux", ".log", ".out", ".fls", ".fdb_latexmk", ".synctex.gz", ".toc", ".bbl", ".blg", ".xdv"]);
const MARKER = ".dashboard-managed";

export const libraryDir = () => join(config.jobSearchDir, "Application PDFs");

/** Move LaTeX build output out of sight. CV .txt files are pdftotext checks; cover letter .txt files are kept (used for paste-in fields). */
export function tidyBuildFiles(): number {
  let moved = 0;
  const dirs = ["cv", "cv/current", "cv/archive", "cover_letters"].map((d) => join(config.jobSearchDir, d));
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) {
      const ext = name.endsWith(".synctex.gz") ? ".synctex.gz" : extname(name).toLowerCase();
      const junk = BUILD_EXT.has(ext) || (ext === ".txt" && basename(dir) !== "cover_letters");
      if (!junk || !statSync(join(dir, name)).isFile()) continue;
      const target = join(dir, ".build");
      mkdirSync(target, { recursive: true });
      renameSync(join(dir, name), join(target, name));
      moved++;
    }
  }
  return moved;
}

/** Resolve a tracker cv_file/cover_letter_file (.tex or .pdf, possibly since moved between cv/, current/, archive/) to its PDF. */
function findPdf(file: string): string | null {
  if (!file) return null;
  const rel = file.replace(/\.tex$/i, ".pdf");
  const direct = resolve(config.jobSearchDir, rel);
  if (existsSync(direct)) return direct;
  const name = basename(rel);
  for (const d of ["cv", "cv/current", "cv/archive", "cover_letters"]) {
    const p = join(config.jobSearchDir, d, name);
    if (existsSync(p)) return p;
  }
  return null;
}

const clean = (s: string) => s.replace(/[\/\\:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim();

function folderName(company: string, role: string) {
  const name = clean(`${company} - ${role}`);
  return name.length > 90 ? name.slice(0, 90).trim() : name;
}

function personName(): string {
  try {
    const { applicant, isExample } = loadApplicant();
    if (!isExample) return clean(`${applicant.firstName} ${applicant.lastName}`);
  } catch { /* profile not set up */ }
  return "";
}

function copyIfNewer(src: string, dest: string) {
  if (existsSync(dest) && statSync(dest).mtimeMs >= statSync(src).mtimeMs && statSync(dest).size === statSync(src).size) return;
  copyFileSync(src, dest);
}

export type DocEntry = { company: string; role: string; status: string; date: string; folder: string; resume: string | null; cover: string | null };

export function syncLibrary(): DocEntry[] {
  const lib = libraryDir();
  mkdirSync(lib, { recursive: true });
  writeFileSync(join(lib, MARKER), "Managed by College Dashboard: rebuilt from the job tracker. Edit the .tex sources, not these copies.\n");
  const who = personName();
  const resumeName = who ? `${who} Resume.pdf` : "Resume.pdf";
  const coverName = who ? `${who} Cover Letter.pdf` : "Cover Letter.pdf";
  const out: DocEntry[] = [];
  const keep = new Set<string>([MARKER]);

  const general = findPdf("cv/main_example.tex");
  if (general) {
    const folder = join(lib, "General");
    mkdirSync(folder, { recursive: true });
    copyIfNewer(general, join(folder, resumeName));
    keep.add("General");
    out.push({ company: "General", role: "Master resume", status: "", date: "", folder, resume: join(folder, resumeName), cover: null });
  }

  const { apps } = readTracker() as { apps: (ReturnType<typeof readTracker>["apps"][number] & { cv_file?: string; cover_letter_file?: string })[] };
  for (const a of apps) {
    const cv = findPdf(a.cv_file ?? "");
    const cl = findPdf(a.cover_letter_file ?? "");
    if (!cv && !cl) continue;
    let name = folderName(a.company, a.role);
    while (keep.has(name)) name += " (2)";
    keep.add(name);
    const folder = join(lib, name);
    mkdirSync(folder, { recursive: true });
    const entry: DocEntry = { company: a.company, role: a.role, status: a.status, date: a.date, folder, resume: null, cover: null };
    for (const f of readdirSync(folder)) if (![resumeName, coverName].includes(f)) rmSync(join(folder, f), { force: true, recursive: true });
    if (cv) { copyIfNewer(cv, join(folder, resumeName)); entry.resume = join(folder, resumeName); } else rmSync(join(folder, resumeName), { force: true });
    if (cl) { copyIfNewer(cl, join(folder, coverName)); entry.cover = join(folder, coverName); } else rmSync(join(folder, coverName), { force: true });
    out.push(entry);
  }
  // Remove folders for applications that were deleted or renamed. Only this folder is touched, and only because of the marker.
  for (const name of readdirSync(lib)) if (!keep.has(name) && name !== ".DS_Store") rmSync(join(lib, name), { recursive: true, force: true });
  return out;
}

let cache: { at: number; docs: DocEntry[] } | null = null;

/** Tidy and rebuild, at most once every 20 seconds. */
export function documents(force = false): DocEntry[] {
  if (!force && cache && Date.now() - cache.at < 20_000) return cache.docs;
  try { tidyBuildFiles(); } catch (e) { console.warn("[documents] tidy failed:", (e as Error).message); }
  const docs = syncLibrary();
  cache = { at: Date.now(), docs };
  return docs;
}

/** Only files inside the library may be served or revealed. */
export function libraryFile(path: string): string | null {
  const abs = resolve(path);
  const rel = relative(libraryDir(), abs);
  if (!rel || rel.startsWith("..") || rel.includes(`..${sep}`) || !abs.toLowerCase().endsWith(".pdf") || !existsSync(abs)) return null;
  return abs;
}

export const isInLibrary = (path: string) => dirname(resolve(path)).startsWith(libraryDir());
