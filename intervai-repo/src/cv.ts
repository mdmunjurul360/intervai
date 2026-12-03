/**
 * cv.ts — CV profiling + CV/Job matching.
 *
 * CV flow (Phase 1):
 *   1. User uploads a PDF document in Telegram.
 *   2. We download the file bytes from Telegram's servers.
 *   3. pdf-parse extracts the text.
 *   4. Gemini builds a structured candidate PROFILE (skills, projects,
 *      experience, education) + honest analysis with Bangladesh-specific
 *      CV rules (photo, NID, Father's Name, page norms, local HR habits).
 *   5. The profile is stored in SQLite and powers everything else:
 *      interview questions, job matching, survival packs.
 *      (CV scanning is the on-ramp, not the product — see the plans.)
 *
 * Job-match flow:
 *   User pastes a job circular → skill-by-skill analysis
 *   (Meets / Partial / Missing + advice), never just a percentage.
 */
import { Context } from "telegraf";
import pdfParse from "pdf-parse";
import { askGeminiJson } from "./gemini";
import { cvProfilePrompt, jobMatchPrompt } from "./prompts";
import {
  CvProfile,
  getCvProfile,
  getUserSettings,
  recordSkillScore,
  saveCvProfile,
} from "./db";
import { clampScore } from "./scoring";
import { replyLong } from "./util";

// Safety limits so a huge file can't break the bot or the AI prompt.
const MAX_FILE_BYTES = 10 * 1024 * 1024; // 10 MB
const MAX_TEXT_CHARS = 12000; // enough for any CV; keeps the prompt sane
const MAX_JOB_CHARS = 8000; // job circulars can be long; cap them too

// ---------------------------------------------------------------------------
// CV upload → profile
// ---------------------------------------------------------------------------

interface CvAnalysisResult {
  profile: CvProfile;
  strengths: string[];
  gaps: string[];
  atsTips: string[];
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((v) => String(v).trim()).filter(Boolean);
}

/** Validate/normalise the profile JSON Gemini returns. */
function parseCvAnalysis(raw: unknown): CvAnalysisResult {
  const obj = (raw ?? {}) as Record<string, unknown>;
  const p = (obj.profile ?? {}) as Record<string, unknown>;

  const projects = Array.isArray(p.projects)
    ? p.projects.map((item) => {
        const pr = (item ?? {}) as Record<string, unknown>;
        return {
          name: String(pr.name ?? "").trim(),
          description: String(pr.description ?? "").trim(),
          tech: asStringArray(pr.tech),
        };
      })
    : [];

  const experience = Array.isArray(p.experience)
    ? p.experience.map((item) => {
        const ex = (item ?? {}) as Record<string, unknown>;
        return {
          title: String(ex.title ?? "").trim(),
          organization: String(ex.organization ?? "").trim() || undefined,
          period: String(ex.period ?? "").trim() || undefined,
          points: asStringArray(ex.points),
        };
      })
    : [];

  const education = Array.isArray(p.education)
    ? p.education.map((item) => {
        const ed = (item ?? {}) as Record<string, unknown>;
        return {
          degree: String(ed.degree ?? "").trim(),
          institution: String(ed.institution ?? "").trim() || undefined,
          year: String(ed.year ?? "").trim() || undefined,
        };
      })
    : [];

  const profile: CvProfile = {
    name: String(p.name ?? "").trim() || undefined,
    summary: String(p.summary ?? "").trim(),
    skills: asStringArray(p.skills),
    projects,
    experience,
    education,
    cvScore: clampScore(p.cvScore),
    bdIssues: asStringArray(p.bdIssues),
    likelyQuestions: asStringArray(p.likelyQuestions),
  };

  if (!profile.summary && profile.skills.length === 0) {
    throw new Error("CV analysis output was empty.");
  }

  return {
    profile,
    strengths: asStringArray(obj.strengths),
    gaps: asStringArray(obj.gaps),
    atsTips: asStringArray(obj.atsTips),
  };
}

function formatCvAnalysis(result: CvAnalysisResult): string {
  const { profile, strengths, gaps, atsTips } = result;
  const lines: string[] = [];

  lines.push(`📄 CV SCORE: ${profile.cvScore}/100`);
  lines.push("");
  lines.push("📋 PROFILE SUMMARY");
  lines.push(profile.summary || "(no summary)");
  lines.push("");

  if (strengths.length > 0) {
    lines.push("💪 STRENGTHS");
    strengths.forEach((s) => lines.push(`• ${s}`));
    lines.push("");
  }

  if (gaps.length > 0) {
    lines.push("⚠️ GAPS & WEAKNESSES");
    gaps.forEach((g) => lines.push(`• ${g}`));
    lines.push("");
  }

  if (profile.bdIssues.length > 0) {
    lines.push("🇧🇩 BANGLADESH CV CHECK");
    profile.bdIssues.forEach((i) => lines.push(`• ${i}`));
    lines.push("");
  }

  if (atsTips.length > 0) {
    lines.push("🎯 ATS & CV TIPS");
    atsTips.forEach((t) => lines.push(`• ${t}`));
    lines.push("");
  }

  if (profile.likelyQuestions.length > 0) {
    lines.push("❓ LIKELY INTERVIEW QUESTIONS FOR YOU");
    profile.likelyQuestions.forEach((q, i) => lines.push(`${i + 1}. ${q}`));
    lines.push("");
  }

  lines.push(
    "💾 Your profile is saved. From now on, mock interviews and job matching will use YOUR real projects and skills."
  );

  return lines.join("\n").trim();
}

/** Handle a document upload while the user is in the "awaiting_cv" flow. */
export async function handleCvUpload(ctx: Context): Promise<void> {
  const userId = ctx.from?.id;
  const message = ctx.message;
  if (!userId || !message || !("document" in message) || !message.document) return;

  const doc = message.document;

  // --- Friendly validation errors -------------------------------------------
  if (doc.mime_type !== "application/pdf") {
    await ctx.reply(
      "⚠️ That file isn't a PDF. Please upload your CV as a PDF file (DOCX and images aren't supported yet)."
    );
    return;
  }

  if (doc.file_size && doc.file_size > MAX_FILE_BYTES) {
    await ctx.reply("⚠️ That PDF is larger than 10 MB. Please upload a smaller CV file.");
    return;
  }

  await ctx.reply("📄 Got your CV! Reading it now…");

  try {
    // --- Download the file from Telegram -----------------------------------
    const fileLink = await ctx.telegram.getFileLink(doc.file_id);
    const response = await fetch(fileLink.toString());
    if (!response.ok) {
      throw new Error(`Telegram download failed (HTTP ${response.status})`);
    }
    const buffer = Buffer.from(await response.arrayBuffer());

    // --- Extract text -------------------------------------------------------
    const parsed = await pdfParse(buffer);
    const text = parsed.text.replace(/\s+/g, " ").trim();

    if (text.length < 50) {
      await ctx.reply(
        "⚠️ I couldn't read any text from that PDF. It might be a scanned image. Please upload a text-based PDF (exported from Word/Google Docs)."
      );
      return;
    }

    const cvText = text.slice(0, MAX_TEXT_CHARS);

    // --- Build the profile with Gemini --------------------------------------
    await ctx.reply("🤖 Building your candidate profile — this takes a few seconds…");
    const raw = await askGeminiJson(cvProfilePrompt(cvText));
    const result = parseCvAnalysis(raw);

    // --- Store profile + record the CV skill score --------------------------
    saveCvProfile(userId, result.profile, cvText);
    recordSkillScore(userId, "cv", result.profile.cvScore, "cv_upload");

    await replyLong(ctx, formatCvAnalysis(result));
    await ctx.reply(
      "Next steps:\n" +
        "🎤 Mock Interview — questions from YOUR CV\n" +
        "🎯 CV + Job Match — paste a job circular\n" +
        "Type /start for the menu."
    );
  } catch (err) {
    console.error("CV profiling failed:", err);
    await ctx.reply(
      "😕 Sorry, something went wrong while reading your CV. Please try again with a different PDF."
    );
  }
}

// ---------------------------------------------------------------------------
// CV + Job circular match
// ---------------------------------------------------------------------------

interface JobMatchResult {
  roleTitle: string;
  overallVerdict: string;
  skills: { requirement: string; status: string; evidence: string; advice: string }[];
  quickWins: string[];
  likelyQuestions: string[];
}

function parseJobMatch(raw: unknown): JobMatchResult {
  const obj = (raw ?? {}) as Record<string, unknown>;
  const skills = Array.isArray(obj.skills)
    ? obj.skills.map((item) => {
        const s = (item ?? {}) as Record<string, unknown>;
        const status = String(s.status ?? "").trim();
        return {
          requirement: String(s.requirement ?? "").trim(),
          status: ["Meets", "Partial", "Missing"].includes(status) ? status : "Partial",
          evidence: String(s.evidence ?? "").trim(),
          advice: String(s.advice ?? "").trim(),
        };
      })
    : [];

  const result: JobMatchResult = {
    roleTitle: String(obj.roleTitle ?? "Unknown role").trim(),
    overallVerdict: String(obj.overallVerdict ?? "").trim(),
    skills,
    quickWins: asStringArray(obj.quickWins),
    likelyQuestions: asStringArray(obj.likelyQuestions),
  };

  if (skills.length === 0 && !result.overallVerdict) {
    throw new Error("Job match output was empty.");
  }
  return result;
}

function statusIcon(status: string): string {
  if (status === "Meets") return "✅";
  if (status === "Missing") return "❌";
  return "🟡";
}

function formatJobMatch(result: JobMatchResult): string {
  const lines: string[] = [];
  lines.push(`🎯 JOB MATCH: ${result.roleTitle}`);
  lines.push("");
  if (result.overallVerdict) {
    lines.push(result.overallVerdict);
    lines.push("");
  }

  lines.push("📋 SKILL BY SKILL");
  for (const s of result.skills) {
    lines.push(`${statusIcon(s.status)} ${s.requirement} — ${s.status}`);
    if (s.evidence) lines.push(`   Evidence: ${s.evidence}`);
    if (s.advice) lines.push(`   Advice: ${s.advice}`);
  }
  lines.push("");

  if (result.quickWins.length > 0) {
    lines.push("⚡ QUICK WINS BEFORE THE INTERVIEW");
    result.quickWins.forEach((w) => lines.push(`• ${w}`));
    lines.push("");
  }

  if (result.likelyQuestions.length > 0) {
    lines.push("❓ QUESTIONS THIS EMPLOYER WILL LIKELY ASK YOU");
    result.likelyQuestions.forEach((q, i) => lines.push(`${i + 1}. ${q}`));
  }

  return lines.join("\n").trim();
}

/** Handle a pasted job circular while in the "awaiting_job" flow. */
export async function handleJobMatch(ctx: Context, jobText: string): Promise<void> {
  const userId = ctx.from?.id;
  if (!userId) return;

  const stored = getCvProfile(userId);
  if (!stored) {
    await ctx.reply(
      "📄 I need your CV profile first. Tap \"Scan my CV\" in the menu (/start), upload your CV, then come back here."
    );
    return;
  }

  if (jobText.trim().length < 80) {
    await ctx.reply(
      "⚠️ That looks too short for a job circular. Paste the full job description (requirements, responsibilities, etc.)."
    );
    return;
  }

  await ctx.reply("🎯 Matching your CV against this job — skill by skill…");

  try {
    const { tone } = getUserSettings(userId);
    const raw = await askGeminiJson(
      jobMatchPrompt(stored.profile, jobText.slice(0, MAX_JOB_CHARS), tone)
    );
    const result = parseJobMatch(raw);
    await replyLong(ctx, formatJobMatch(result));
    await ctx.reply(
      "Want to practise for this exact job? Start a 🎤 Mock Interview and use this role name. (/start)"
    );
  } catch (err) {
    console.error("Job match failed:", err);
    await ctx.reply("😕 Sorry, the job match failed. Please paste the circular again.");
  }
}
