/**
 * progress.ts — the /progress and /drills commands.
 *
 * /progress shows the Readiness Score (average of latest per-skill
 * scores), how it moved since the first measurement (e.g. 42 → 71),
 * a per-skill breakdown, and the top recurring weaknesses.
 * This "memory over time" is IntervAI's edge over generic chatbots.
 */
import { Context } from "telegraf";
import {
  SKILL_LABELS,
  getDrillQuestions,
  getReadiness,
  getSkillTrends,
  getTopWeaknesses,
} from "./db";
import { verdictFor } from "./scoring";
import { replyLong } from "./util";

/** A tiny text bar: ██████░░░░ (10 blocks = 100 points). */
function bar(score: number): string {
  const filled = Math.round(score / 10);
  return "█".repeat(filled) + "░".repeat(10 - filled);
}

export async function handleProgress(ctx: Context): Promise<void> {
  const userId = ctx.from?.id;
  if (!userId) return;

  const readiness = getReadiness(userId);
  if (!readiness) {
    await ctx.reply(
      "📊 No scores yet. Upload your CV (📄 Scan my CV) or finish a 🎤 Mock Interview, and your Readiness Score will appear here."
    );
    return;
  }

  const trends = getSkillTrends(userId);
  const weaknesses = getTopWeaknesses(userId, 5);

  const lines: string[] = [];
  lines.push(`📊 READINESS SCORE: ${readiness.now}/100 (${verdictFor(readiness.now)})`);
  if (readiness.atStart !== readiness.now) {
    const arrow = readiness.now > readiness.atStart ? "📈" : "📉";
    lines.push(`${arrow} Progress: ${readiness.atStart} → ${readiness.now}`);
  }
  lines.push("");

  lines.push("🎯 SKILL BREAKDOWN");
  for (const t of trends) {
    const delta = t.latest - t.first;
    const deltaText =
      t.count > 1 ? ` (${delta >= 0 ? "+" : ""}${delta} since start)` : "";
    lines.push(`${SKILL_LABELS[t.skill]}: ${bar(t.latest)} ${t.latest}/100${deltaText}`);
  }
  lines.push("");

  if (weaknesses.length > 0) {
    lines.push("⚠️ RECURRING WEAKNESSES");
    weaknesses.forEach((w) => lines.push(`• ${w.tag} (×${w.count})`));
    lines.push("");
  }

  lines.push(
    "Keep practising — every mock interview, voice answer and debrief updates these numbers."
  );

  await replyLong(ctx, lines.join("\n").trim());
}

export async function handleDrills(ctx: Context): Promise<void> {
  const userId = ctx.from?.id;
  if (!userId) return;

  const drills = getDrillQuestions(userId, 20);
  if (drills.length === 0) {
    await ctx.reply(
      "📝 Your drill list is empty. After a real interview, use 🩺 Post-Interview Debrief — the real questions you faced will be saved here for practice."
    );
    return;
  }

  const lines: string[] = ["📝 YOUR DRILL LIST (real questions to practise)", ""];
  drills.forEach((d, i) => lines.push(`${i + 1}. ${d.question}`));
  lines.push("");
  lines.push("Practise these in a 🎤 Mock Interview, or convert your Bangla answers with 🌉 Bridge.");

  await replyLong(ctx, lines.join("\n").trim());
}
