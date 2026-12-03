/**
 * scoring.ts — the honest scoring engine (IntervAI's core).
 *
 * Every interview answer is judged against a FIXED 6-criteria rubric
 * (from PLAN_chatgpt.md), never by vibes:
 *
 *   Relevance            20%
 *   Answer structure     15%
 *   Technical accuracy   25%
 *   Examples & evidence  20%
 *   Communication clarity 10%
 *   Language & delivery  10%
 *
 * Gemini scores each criterion 0-100 and explains itself in JSON.
 * The OVERALL score is then computed here, deterministically, as the
 * weighted sum — the model never gets to invent the final number.
 * Verdict bands turn the number into plain words:
 *
 *   0–39   Not Interview Ready
 *   40–59  Weak
 *   60–74  Developing
 *   75–89  Interview Ready
 *   90–100 Strong
 *
 * The user-facing feedback always uses the same fixed format:
 *   Overall score → Verdict → What went wrong → What a recruiter
 *   might think → How to improve → Next challenge → Final assessment
 */
import type { Skill } from "./db";

// ---------------------------------------------------------------------------
// Rubric definition
// ---------------------------------------------------------------------------
export interface CriteriaScores {
  relevance: number; // 0-100 — did they answer the actual question?
  structure: number; // 0-100 — organised, easy to follow?
  technical: number; // 0-100 — factually/conceptually correct?
  examples: number; // 0-100 — specific evidence, not generic claims?
  clarity: number; // 0-100 — clear communication?
  language: number; // 0-100 — English quality & delivery?
}

export const RUBRIC_WEIGHTS: Record<keyof CriteriaScores, number> = {
  relevance: 0.2,
  structure: 0.15,
  technical: 0.25,
  examples: 0.2,
  clarity: 0.1,
  language: 0.1,
};

export const CRITERIA_LABELS: Record<keyof CriteriaScores, string> = {
  relevance: "Relevance",
  structure: "Structure",
  technical: "Technical accuracy",
  examples: "Examples & evidence",
  clarity: "Clarity",
  language: "Language & delivery",
};

// ---------------------------------------------------------------------------
// Verdict bands
// ---------------------------------------------------------------------------
export type Verdict =
  | "Not Interview Ready"
  | "Weak"
  | "Developing"
  | "Interview Ready"
  | "Strong";

export function verdictFor(score: number): Verdict {
  if (score >= 90) return "Strong";
  if (score >= 75) return "Interview Ready";
  if (score >= 60) return "Developing";
  if (score >= 40) return "Weak";
  return "Not Interview Ready";
}

/** The score a candidate needs to be considered hireable for a role. */
export const HIREABLE_SCORE = 75;

// ---------------------------------------------------------------------------
// Evaluation shape (what Gemini returns as JSON — see prompts.ts)
// ---------------------------------------------------------------------------
export interface Evaluation {
  criteria: CriteriaScores;
  whatWentWrong: string[];
  recruiterThinks: string;
  howToImprove: string[];
  /** A stronger version of the answer — built ONLY from what the user said. */
  strongerAnswer: string;
  /** One specific exercise targeting the weakest area. */
  nextChallenge: string;
  finalAssessment: string;
  /** Short weakness tags for the tracker, e.g. "no specific examples". */
  weaknesses: string[];
  /** Voice only: verbatim transcript of the voice note. */
  transcript?: string;
}

/** Deterministic weighted overall score (0-100). */
export function overallScore(criteria: CriteriaScores): number {
  let total = 0;
  (Object.keys(RUBRIC_WEIGHTS) as (keyof CriteriaScores)[]).forEach((key) => {
    const value = clampScore(criteria[key]);
    total += value * RUBRIC_WEIGHTS[key];
  });
  return Math.round(total);
}

export function clampScore(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, Math.round(n)));
}

// ---------------------------------------------------------------------------
// Parsing Gemini's JSON evaluation (defensive — models drift sometimes)
// ---------------------------------------------------------------------------
function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((v) => String(v).trim()).filter(Boolean);
}

function asString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Parse an Evaluation from raw model output. Accepts a JSON string or an
 * already-parsed object. Throws if the output is unusable — callers show
 * a friendly retry message in that case.
 */
export function parseEvaluation(raw: unknown): Evaluation {
  let obj: Record<string, unknown>;
  if (typeof raw === "string") {
    const cleaned = raw.replace(/```json|```/g, "").trim();
    obj = JSON.parse(cleaned) as Record<string, unknown>;
  } else if (raw && typeof raw === "object") {
    obj = raw as Record<string, unknown>;
  } else {
    throw new Error("Evaluation output was not JSON.");
  }

  const c = (obj.criteria ?? {}) as Record<string, unknown>;
  const evaluation: Evaluation = {
    criteria: {
      relevance: clampScore(c.relevance),
      structure: clampScore(c.structure),
      technical: clampScore(c.technical),
      examples: clampScore(c.examples),
      clarity: clampScore(c.clarity),
      language: clampScore(c.language),
    },
    whatWentWrong: asStringArray(obj.whatWentWrong),
    recruiterThinks: asString(obj.recruiterThinks),
    howToImprove: asStringArray(obj.howToImprove),
    strongerAnswer: asString(obj.strongerAnswer),
    nextChallenge: asString(obj.nextChallenge),
    finalAssessment: asString(obj.finalAssessment),
    weaknesses: asStringArray(obj.weaknesses),
    transcript: asString(obj.transcript) || undefined,
  };

  if (!evaluation.finalAssessment && evaluation.whatWentWrong.length === 0) {
    throw new Error("Evaluation output was empty.");
  }
  return evaluation;
}

// ---------------------------------------------------------------------------
// Mapping rubric criteria → tracked skills (for Readiness Score)
// ---------------------------------------------------------------------------
export function criteriaToSkills(criteria: CriteriaScores): Partial<Record<Skill, number>> {
  return {
    content: criteria.technical,
    english: criteria.language,
    structure: criteria.structure,
    project_explanation: criteria.examples,
  };
}

// ---------------------------------------------------------------------------
// Formatting — the fixed feedback format users always see.
// ---------------------------------------------------------------------------
export function formatEvaluation(evaluation: Evaluation): string {
  const overall = overallScore(evaluation.criteria);
  const verdict = verdictFor(overall);
  const gap = HIREABLE_SCORE - overall;

  const lines: string[] = [];
  lines.push(`📊 Overall score: ${overall}/100`);
  lines.push(`⚖️ Verdict: ${verdict}`);
  if (gap > 0) {
    lines.push(
      `🎯 Hireable level is ${HIREABLE_SCORE}+ — you are ${gap} points below it.`
    );
  } else {
    lines.push(`🎯 You are at hireable level (${HIREABLE_SCORE}+) for this answer.`);
  }
  lines.push("");

  // Per-criterion breakdown (so deductions are never a mystery).
  lines.push("🔍 Score breakdown:");
  (Object.keys(RUBRIC_WEIGHTS) as (keyof CriteriaScores)[]).forEach((key) => {
    const pct = Math.round(RUBRIC_WEIGHTS[key] * 100);
    lines.push(`• ${CRITERIA_LABELS[key]} (${pct}%): ${evaluation.criteria[key]}/100`);
  });
  lines.push("");

  if (evaluation.whatWentWrong.length > 0) {
    lines.push("❌ What went wrong:");
    evaluation.whatWentWrong.forEach((item) => lines.push(`• ${item}`));
    lines.push("");
  }

  if (evaluation.recruiterThinks) {
    lines.push("🧑‍💼 What a recruiter might think:");
    lines.push(`"${evaluation.recruiterThinks}"`);
    lines.push("");
  }

  if (evaluation.howToImprove.length > 0) {
    lines.push("🛠️ How to improve:");
    evaluation.howToImprove.forEach((item) => lines.push(`• ${item}`));
    lines.push("");
  }

  if (evaluation.strongerAnswer) {
    lines.push("✅ A stronger version (using only your own facts):");
    lines.push(evaluation.strongerAnswer);
    lines.push("");
  }

  if (evaluation.nextChallenge) {
    lines.push("🎯 Your next challenge:");
    lines.push(evaluation.nextChallenge);
    lines.push("");
  }

  if (evaluation.finalAssessment) {
    lines.push("🏁 Final assessment:");
    lines.push(evaluation.finalAssessment);
  }

  return lines.join("\n").trim();
}

// ---------------------------------------------------------------------------
// Voice-note delivery metrics (deterministic, computed in code — not by AI)
// ---------------------------------------------------------------------------
const FILLER_PATTERNS: { label: string; regex: RegExp }[] = [
  { label: "um", regex: /\b(um+|umm+)\b/gi },
  { label: "uh", regex: /\b(uh+|uhh+)\b/gi },
  { label: "ah", regex: /\b(ah+|ahh+)\b/gi },
  { label: "erm", regex: /\b(erm+|er)\b/gi },
  { label: "like", regex: /\blike\b/gi },
  { label: "you know", regex: /\byou know\b/gi },
  { label: "basically", regex: /\bbasically\b/gi },
  { label: "actually", regex: /\bactually\b/gi },
];

export interface VoiceMetrics {
  wordCount: number;
  wordsPerMinute: number | null; // null if duration unknown
  fillerTotal: number;
  fillerBreakdown: { label: string; count: number }[];
}

/**
 * Compute pace + filler-word metrics from a transcript.
 * These are ESTIMATES: they depend on transcription quality, and words
 * like "like" are sometimes real words, not fillers. The bot says so.
 */
export function computeVoiceMetrics(
  transcript: string,
  durationSeconds: number | null
): VoiceMetrics {
  const words = transcript.trim().split(/\s+/).filter(Boolean);
  const wordCount = words.length;

  let wordsPerMinute: number | null = null;
  if (durationSeconds && durationSeconds > 0) {
    wordsPerMinute = Math.round(wordCount / (durationSeconds / 60));
  }

  const fillerBreakdown = FILLER_PATTERNS.map(({ label, regex }) => ({
    label,
    count: (transcript.match(regex) ?? []).length,
  })).filter((f) => f.count > 0);

  const fillerTotal = fillerBreakdown.reduce((sum, f) => sum + f.count, 0);

  return { wordCount, wordsPerMinute, fillerTotal, fillerBreakdown };
}

export function formatVoiceMetrics(metrics: VoiceMetrics): string {
  const lines: string[] = ["🎙️ Voice delivery (estimated from transcript):"];
  lines.push(`• Words spoken: ${metrics.wordCount}`);
  if (metrics.wordsPerMinute !== null) {
    let paceNote = "a comfortable pace";
    if (metrics.wordsPerMinute < 100) paceNote = "quite slow — try to be a bit more fluent";
    else if (metrics.wordsPerMinute > 170) paceNote = "quite fast — slow down so the interviewer can follow";
    lines.push(`• Speaking pace: ~${metrics.wordsPerMinute} words/min (${paceNote})`);
  } else {
    lines.push("• Speaking pace: could not measure (no duration info)");
  }
  if (metrics.fillerTotal > 0) {
    const detail = metrics.fillerBreakdown
      .map((f) => `${f.label} ×${f.count}`)
      .join(", ");
    lines.push(`• Filler words: ${metrics.fillerTotal} (${detail})`);
  } else {
    lines.push("• Filler words: none detected — clean delivery.");
  }
  lines.push(
    "ℹ️ These numbers are estimates from the transcript; transcription is not perfect."
  );
  return lines.join("\n");
}
