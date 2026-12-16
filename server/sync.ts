import { syncCanvas } from "./connectors/canvas";
import { syncSchoolMail, syncOutlookMail } from "./connectors/applemail";
import { syncAppleCalendar } from "./connectors/applecal";
import { accounts, syncCalendar, syncDrive, syncGmail } from "./connectors/google";
import { autoApplyStatusUpdates } from "./apply/routes";
import { documents } from "./documents";
import { syncInterviewEvents } from "./interviews";

const MIN = 60_000;
const running = new Set<string>();

async function once(name: string, fn: () => Promise<void>) {
  if (running.has(name)) return;
  running.add(name);
  try { await fn(); } finally { running.delete(name); }
}

export const jobs = {
  canvas: () => once("canvas", syncCanvas),
  calendar: () => once("calendar", async () => { for (const a of accounts()) await syncCalendar(a.email); }),
  gmail: () => once("gmail", async () => { for (const a of accounts()) await syncGmail(a.email); await autoApplyStatusUpdates(); await syncInterviewEvents().catch(() => {}); }),
  schoolmail: () => once("schoolmail", async () => { await syncSchoolMail(); await syncOutlookMail(); await autoApplyStatusUpdates(); await syncInterviewEvents().catch(() => {}); }),
  applecal: () => once("applecal", syncAppleCalendar),
  documents: () => once("documents", async () => { documents(true); }),
  drive: () => once("drive", async () => { for (const a of accounts()) await syncDrive(a.email); }),
};

export async function syncAll() {
  await Promise.all(Object.values(jobs).map((j) => j()));
}

export function startScheduler() {
  setInterval(jobs.gmail, 5 * MIN);
  setInterval(jobs.documents, 10 * MIN); // keeps Application PDFs in step with the tracker
  setInterval(jobs.schoolmail, 2 * MIN); // local file read, cheap
  setInterval(jobs.calendar, 10 * MIN);
  setInterval(jobs.applecal, 5 * MIN); // local file read, cheap
  setInterval(jobs.canvas, 30 * MIN);
  setInterval(jobs.drive, 30 * MIN);
  syncAll();
}
