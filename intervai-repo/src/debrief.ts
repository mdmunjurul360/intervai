/**
 * debrief.ts — Post-Interview Debrief ("Interview Autopsy").
 *
 * After a REAL interview, the user reports what happened (questions
 * asked, what they answered, how it felt). The bot:
 *   - scores each reported answer,
 *   - shows where they most likely lost marks,
 *   - saves the real questions to their personal drill list,
 *   - records weakness tags for the tracker.
 *
 * Every real failure becomes a training asset — and over time these
 * reports are the seed of a Bangladesh interview-question database.
 */
import { Context } from "telegraf";
import { askGeminiJson } from "./gemini";
import { debriefPrompt } from "./prompts";
import {
  addDrillQuestions,
  getUserSettings,
  recordWeaknesses,
} from "./db";
import { clampScore, verdictFor } from "./scoring";
import { replyLong } from "./util";

interface DebriefResult {
  overallVerdict: string;
  answers: { question: string; theirAnswer: string; score: number; problem: string }[];
  likelyFailurePoints: string[];
  whatWentWell: string[];
  drillQuestions: string[];
  weaknesses: string[];
  nextSteps: string[];
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((v) => String(v).trim()).filter(Boolean);
}

function parseDebrief(raw: unknown): DebriefResult {
  const obj = (raw ?? {}) as Record<string, unknown>;
  const answers = Array.isArray(obj.answers)
    ? obj.answers.map((item) => {
        const a = (item ?? {}) as Record<string, unknown>;
        return {
          question: String(a.question ?? "").trim(),
          theirAnswer: String(a.theirAnswer ?? "").trim(),
          score: clampScore(a.score),
          problem: String(a.problem ?? "").trim(),
        };
      })
    : [];

  const result: DebriefResult = {
    overallVerdict: String(obj.overallVerdict ?? "").trim(),
    answers,
    likelyFailurePoints: asStringArray(obj.likelyFailurePoints),
    whatWentWell: asStringArray(obj.whatWentWell),
    drillQuestions: asStringArray(obj.drillQuestions),
    weaknesses: asStringArray(obj.weaknesses),
    nextSteps: asStringArray(obj.nextSteps),
  };

  if (!result.overallVerdict && answers.length === 0) {
    throw new Error("Debrief output was empty.");
  }
  return result;
}

function formatDebrief(result: DebriefResult): string {
  const lines: string[] = ["🩺 INTERVIEW DEBRIEF", ""];

  if (result.overallVerdict) {
    lines.push(result.overallVerdict);
    lines.push("");
  }

  if (result.answers.length > 0) {
    lines.push("📋 ANSWER BY ANSWER");
    result.answers.forEach((a, i) => {
      lines.push(`${i + 1}. Q: ${a.question}`);
      if (a.theirAnswer) lines.push(`   You said: ${a.theirAnswer}`);
      lines.push(`   Score: ${a.score}/100 (${verdictFor(a.score)})`);
      if (a.problem) lines.push(`   Problem: ${a.problem}`);
    });
    lines.push("");
  }

  if (result.likelyFailurePoints.length > 0) {
    lines.push("⚠️ WHERE YOU MOST LIKELY LOST MARKS");
    result.likelyFailurePoints.forEach((p) => lines.push(`• ${p}`));
    lines.push("");
  }

  if (result.whatWentWell.length > 0) {
    lines.push("✅ WHAT GENUINELY WENT WELL");
    result.whatWentWell.forEach((p) => lines.push(`• ${p}`));
    lines.push("");
  }

  if (result.nextSteps.length > 0) {
    lines.push("🎯 NEXT STEPS");
    result.nextSteps.forEach((s) => lines.push(`• ${s}`));
    lines.push("");
  }

  if (result.drillQuestions.length > 0) {
    lines.push(
      `💾 ${result.drillQuestions.length} real question(s) saved to your drill list — see them with /drills.`
    );
  }

  return lines.join("\n").trim();
}

/** Handle a real-interview report in the "awaiting_debrief" flow. */
export async function handleDebrief(ctx: Context, report: string): Promise<void> {
  const userId = ctx.from?.id;
  if (!userId) return;

  if (report.trim().length < 60) {
    await ctx.reply(
      "🩺 Tell me more: which company/role, what questions were asked, and what you answered. The more detail, the more honest the debrief."
    );
    return;
  }

  await ctx.reply("🩺 Analysing your interview…");

  try {
    const { tone } = getUserSettings(userId);
    const raw = await askGeminiJson(debriefPrompt(report.slice(0, 8000), tone));
    const result = parseDebrief(raw);

    // Persist: drill questions + weakness tags feed future practice.
    if (result.drillQuestions.length > 0) {
      addDrillQuestions(userId, result.drillQuestions, "debrief");
    }
    if (result.weaknesses.length > 0) {
      recordWeaknesses(userId, result.weaknesses);
    }

    await replyLong(ctx, formatDebrief(result));
    await ctx.reply("Type /start for the menu, or /drills to see your practice list.");
  } catch (err) {
    console.error("Debrief failed:", err);
    await ctx.reply("😕 Sorry, the debrief failed. Please send your report again.");
  }
}
