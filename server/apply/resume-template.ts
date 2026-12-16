import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { AI_PATH } from "../ai";
import { protectedExperience, protectedExperiencePrompt, type ProtectedExperience } from "../candidate-profile";

const skeleton = "templates/cv/us-onepage/template.tex";
const manifest = "templates/cv/us-onepage/TEMPLATE.md";
const preamble = (source: string) => source.split("\\begin{document}")[0]!;
const withoutComments = (source: string) => source.replace(/(?<!\\)%[^\n]*/g, "");
const normalize = (source: string) => withoutComments(source).replace(/\s+/g, "");
const sectionNames = ["Education", "Experience", "Leadership", "Projects", "Technical Skills"];
const bodyCommands = new Set(["headerblock", "entry", "entrynosub", "skillrow", "section", "begin", "end", "item",
  "par", "noindent", "vspace", "textbf", "textit", "textnormal", "emph", "href", "url", "cdot", "textbullet", "LaTeX"]);

export function resumeTemplatePrompt(directory: string, rules: ProtectedExperience[] = protectedExperience()) {
  const templateFile = join(directory, skeleton);
  const manifestFile = join(directory, manifest);
  if (!existsSync(templateFile) || !existsSync(manifestFile)) throw new Error("The active us-onepage resume template is missing.");
  const templatePrefix = normalize(preamble(readFileSync(templateFile, "utf8")));
  const examples = ["cv/current", "cv"].flatMap((folder) => {
    const absolute = join(directory, folder);
    if (!existsSync(absolute)) return [];
    return readdirSync(absolute, { withFileTypes: true }).flatMap((file) => {
      if (!file.isFile() || !/^main_(?!example\.tex$).+\.tex$/.test(file.name)) return [];
      const path = join(absolute, file.name);
      if (!existsSync(path.replace(/\.tex$/, ".pdf"))) return [];
      const content = readFileSync(path, "utf8");
      if (normalize(preamble(content)) !== templatePrefix) return [];
      return [{ path: `${folder}/${file.name}`, time: statSync(path).mtimeMs }];
    });
  }).sort((a, b) => b.time - a.time).slice(0, 2).map((entry) => entry.path);

  return `MANDATORY RESUME FORMAT AND CONTENT RULES (apply before writing; these override any older workflow wording):
- Read \`${skeleton}\` and \`${manifest}\`. Copy the template preamble unchanged and write the tailored content inside its document body. The active format is us-onepage: 10pt US Letter article, Charter font, single column, one page, no colored moderncv layout, no alternate template or old preamble. Use the template's headerblock, entry, entrynosub and skillrow macros. Headings in order: Education, Experience, optional Leadership, optional Projects, Technical Skills.
- ${examples.length ? `Read ${examples.map((path) => `\`${path}\``).join(" and ")} as completed layout examples. Reuse their structure and density only.` : "Use the active skeleton's structure and follow the manifest for section density."} The candidate profile is the only source for claims. Keep the header city and state only, with visible phone and email, and follow any restriction the profile states on links.
${rules.length ? `${protectedExperiencePrompt(rules)}\n` : ""}- Fill nearly the entire printable page. Aim for the final skills line to end around 0.6–0.8 inches from the sheet's bottom. If the last line is more than one inch from the bottom, add relevant verified accomplishments, project scope, methods or outcomes. If it spills, cut lower-value content. Keep the preset type, margins and spacing. Independently review the draft, then compile with lualatex, inspect the rendered page and confirm readable extracted text. Report the PDF only after the matching .tex has also been saved.`;
}

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** LaTeX-escaped form of plain text as it would appear in the source ("R&D" -> "R\&D"). */
const latex = (text: string) => text.replace(/([&%#_$])/g, "\\$1");
/** Technology names that happen to contain a digit ("ADLS Gen2", "Python 3", "GPT-4o") are not figures about the employer's work. */
const TECH_WITH_DIGITS = /\b(?:gen\s?2|python\s?3(?:\.\d+)?|gpt-?\d(?:\.\d)?o?|claude\s?\d(?:\.\d)?|llama-?\d(?:\.\d)?|gemini\s?\d(?:\.\d)?|oauth\s?2(?:\.0)?|s3|ec2|k8s|web3|microsoft\s+365)\b/gi;

/** Check one protected employer's entry: position, title, and no figures or internal names beyond what the profile allows. */
function checkProtected(experience: string, rule: ProtectedExperience) {
  const section = experience.split(/\\section\s*\{/)[0]!;
  const entries = [...section.matchAll(/\\entry\s*\{([^}]*)\}([\s\S]*?)(?=\\entry\b|\\section\b|$)/g)];
  const index = entries.findIndex((entry) => entry[1]!.trim() === rule.employer || entry[1]!.trim() === latex(rule.employer));
  if (index < 0) {
    if (rule.lead) throw new Error(`Lead Experience with the ${rule.employer} entry from the profile.`);
    return;
  }
  if (rule.lead && index !== 0) throw new Error(`Lead Experience with the ${rule.employer} entry from the profile.`);
  const entry = entries[index]![2]!;
  if (rule.title && !entry.includes(rule.title) && !entry.includes(latex(rule.title))) throw new Error(`Use the title "${rule.title}" for ${rule.employer}.`);
  const bullets = entry.includes("\\begin{itemize}") ? entry.slice(entry.indexOf("\\begin{itemize}") + "\\begin{itemize}".length) : "";
  let allowed = bullets;
  for (const phrase of rule.allowedPhrases ?? []) {
    for (const form of new Set([phrase, latex(phrase)])) allowed = allowed.replace(new RegExp(escapeRegex(form).replace(/\s+/g, "\\s+"), "gi"), "");
  }
  allowed = allowed.replace(TECH_WITH_DIGITS, "");
  const names = (rule.internalNames ?? []).map(escapeRegex);
  const pattern = new RegExp(`\\d[\\w.,%+]*${names.length ? `|\\b(?:${names.join("|")})\\b` : ""}`, "gi");
  const found = [...allowed.matchAll(pattern)].map((item) => item[0]);
  if (found.length) {
    const permitted = rule.allowedPhrases?.length ? `Only ${rule.allowedPhrases.join(", ")} may appear.` : "No figures may appear.";
    throw new Error(`Remove unapproved ${rule.employer} metrics or internal names (found: ${[...new Set(found)].slice(0, 4).join(", ")}). ${permitted} Follow the profile's protected-experience rules.`);
  }
}

export function verifyResumeSource(source: string, template: string, grad?: string | null, rules: ProtectedExperience[] = []) {
  if (normalize(preamble(source)) !== normalize(preamble(template))) throw new Error("Resume must use the active us-onepage template and its unchanged preamble.");
  const match = /\\begin\{document\}([\s\S]*?)\\end\{document\}\s*$/.exec(withoutComments(source));
  if (!match) throw new Error("Resume must contain one complete LaTeX document.");
  const body = match[1]!;
  for (const command of body.matchAll(/\\([a-zA-Z]+)/g)) {
    if (!bodyCommands.has(command[1]!)) throw new Error(`Resume body uses a command outside the active template: \\${command[1]}.`);
  }
  if ([...body.matchAll(/\\vspace\*?\s*\{([^}]+)\}/g)].some((item) => !/^0\.[0-5]\d*em$/.test(item[1]!.trim()))) {
    throw new Error("Keep the template's vertical spacing. Fill the page with relevant content.");
  }
  if ([...body.matchAll(/\\(?:begin|end)\s*\{([^}]+)\}/g)].some((item) => item[1] !== "itemize")) throw new Error("Resume entries must use the template's single-column lists.");
  const sections = [...body.matchAll(/\\section\s*\{([^}]+)\}/g)].map((entry) => entry[1]!);
  if (sections[0] !== "Education" || sections[1] !== "Experience" || sections.at(-1) !== "Technical Skills" ||
      sections.some((name, index) => !sectionNames.includes(name) || (index > 0 && sectionNames.indexOf(name) <= sectionNames.indexOf(sections[index - 1]!)))) {
    throw new Error("Use Education, Experience, optional Leadership, optional Projects, and Technical Skills in template order.");
  }
  if (!/^\s*\\headerblock\b/.test(body) || /\[(?:YOUR_|INSTITUTION|MONTH YEAR|DEGREE)|references available|\bu\.?s\.? citizen\b/i.test(body)) {
    throw new Error("Fill the template header and remove placeholders and citizenship labels.");
  }
  if (grad && !body.includes(`Expected ${grad}`)) throw new Error(`Use Expected ${grad} in the Education entry.`);
  const experience = body.split(/\\section\s*\{Experience\}/)[1] ?? "";
  for (const rule of rules) checkProtected(experience, rule);
}

export function verifyResumePageFill(bbox: string) {
  const words = [...bbox.matchAll(/<word\b[^>]*\byMax="([\d.]+)"/g)];
  const bottom = words.reduce((max, word) => Math.max(max, Number(word[1])), 0);
  if (bottom < 720) throw new Error("The resume leaves more than one inch empty below the last line. Add relevant verified achievements or project details while keeping the preset spacing.");
  if (bottom > 758) throw new Error("Text extends beyond the template's bottom margin. Cut lower-priority words or lines.");
}

const cvPath = (directory: string, value: string) => {
  const base = realpathSync(join(directory, "cv"));
  if (!basename(value).startsWith("main_") || !value.endsWith(".pdf") || basename(value) === "main_example.pdf") throw new Error("Resume output must be a tailored cv/main_*.pdf file.");
  const target = resolve(directory, value);
  const parent = realpathSync(dirname(target));
  const within = relative(base, parent);
  if (within === ".." || within.startsWith(`..${sep}`) || isAbsolute(within)) throw new Error("Resume must be saved inside the CV directory.");
  return join(parent, basename(target));
};

async function command(args: string[], cwd: string) {
  const child = Bun.spawn(args, { cwd, env: { ...process.env, PATH: AI_PATH }, stdout: "pipe", stderr: "pipe", timeout: 30_000 });
  const [code, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  if (code !== 0) throw new Error(`${args[0]} could not verify the resume. ${(out + err).split("\n").find((line) => /^!|^.*Error:|no writeable cache/i.test(line))?.slice(0, 140) ?? "Check the LaTeX source and dependencies."}`);
  return out;
}

export async function verifyResumeOutput(directory: string, value: string, startedAt: number, grad?: string | null, publish = true, rules: ProtectedExperience[] = protectedExperience()) {
  const pdf = cvPath(directory, value);
  const tex = pdf.replace(/\.pdf$/, ".tex");
  if (!existsSync(tex) || realpathSync(tex) !== tex || !statSync(tex).isFile() || statSync(tex).mtimeMs + 1000 < startedAt) throw new Error("A newly written matching LaTeX resume source is required.");
  const source = readFileSync(tex, "utf8");
  const template = readFileSync(join(directory, skeleton), "utf8");
  verifyResumeSource(source, template, grad, rules);
  const temporary = mkdtempSync(join(dirname(pdf), ".resume-check-"));
  try {
    const draft = join(temporary, "resume.tex");
    writeFileSync(draft, source, { mode: 0o600 });
    await command(["lualatex", "-no-shell-escape", "-interaction=nonstopmode", "-file-line-error", "-halt-on-error", "resume.tex"], temporary);
    const verified = join(temporary, "resume.pdf");
    const [info, extracted, bbox] = await Promise.all([command(["pdfinfo", verified], temporary),
      command(["pdftotext", "-layout", verified, "-"], temporary), command(["pdftotext", "-bbox", verified, "-"], temporary)]);
    if (!/^Pages:\s+1\s*$/m.test(info) || !/^Page size:\s+612 x 792 pts/m.test(info)) throw new Error("Resume must compile to exactly one US Letter page. Cut lower-priority lines before resizing anything.");
    verifyResumePageFill(bbox);
    if (!/\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/i.test(extracted) || !/\b\d{3}[ .()-]*\d{3}[ .-]*\d{4}\b/.test(extracted) || !/^\s*TECHNICAL SKILLS\s*$/m.test(extracted)) {
      throw new Error("Extracted PDF must include readable contact details and all template sections.");
    }
    if (publish) renameSync(verified, pdf);
    return pdf;
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}
