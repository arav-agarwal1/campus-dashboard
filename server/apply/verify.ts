import { db } from "../db";
import { syncSchoolMail, syncOutlookMail } from "../connectors/applemail";
import { emailBody } from "../connectors/mailbody";

/**
 * Workday sends a "verify your account" email after account creation. Find the newest one
 * since `sinceIso` and return its verification link. Mail is re-synced first so we don't wait
 * for the 2-minute schedule.
 */
export async function findVerificationLink(sinceIso: string, hostHint?: string): Promise<string | null> {
  await syncSchoolMail().catch(() => {});
  await syncOutlookMail().catch(() => {});
  const rows = db.query(
    `SELECT id FROM emails
     WHERE date >= $since
       AND (lower(from_addr) LIKE '%workday%' OR lower(subject) LIKE '%verify%' OR lower(subject) LIKE '%activate%' OR lower(subject) LIKE '%confirm your%')
     ORDER BY date DESC LIMIT 5`,
  ).all({ $since: sinceIso }) as { id: string }[];
  for (const r of rows) {
    const mail = await emailBody(r.id).catch(() => null);
    if (!mail?.body) continue;
    const links = [...mail.body.matchAll(/https:\/\/[^\s"'<>)\]]+/g)].map((m) => m[0]);
    const pick = links.find((l) => /myworkday(jobs|site)?\.com/i.test(l) && /verif|activat|confirm|token/i.test(l) && (!hostHint || l.includes(hostHint)))
      ?? links.find((l) => /myworkday(jobs|site)?\.com/i.test(l) && /verif|activat|confirm|token/i.test(l));
    if (pick) return pick;
  }
  return null;
}
