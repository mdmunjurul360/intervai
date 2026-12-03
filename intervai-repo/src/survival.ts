/**
 * survival.ts — Interview Day / Survival Mode.
 *
 * For when a real interview is tomorrow (or in 24-48 hours):
 *   1. User sends one message: when + role/company
 *      (e.g. "Tomorrow 10am, Junior Software Engineer at Brain Station").
 *   2. Gemini builds a survival pack from their CV profile + known
 *      weaknesses: revision topics, a polished self-intro script,
 *      a checklist, and 5 rapid-fire questions.
 *   3. The rapid-fire questions run through the normal interview
 *      engine (same honest scoring), in "survival" mode.
 */
import { Context } from "telegraf";
import { askGeminiJson } from "./gemini";
import { survivalPackPrompt } from "./prompts";
import { getCvProfile, getTopWeaknesses } from "./db";
import { startInterview } from "./interview";
import { replyLong } from "./util";

interface SurvivalPack {
  revisionTopics: string[];
  selfIntro: string;
  checklist: string[];
  rapidFireQuestions: string[];
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((v) => String(v).trim()).filter(Boolean);
}

function parseSurvivalPack(raw: unknown): SurvivalPack {
  const obj = (raw ?? {}) as Record<string, unknown>;
  const pack: SurvivalPack = {
    revisionTopics: asStringArray(obj.revisionTopics),
    selfIntro: String(obj.selfIntro ?? "").trim(),
    checklist: asStringArray(obj.checklist),
    rapidFireQuestions: asStringArray(obj.rapidFireQuestions),
  };
  if (pack.rapidFireQuestions.length === 0 && !pack.selfIntro) {
    throw new Error("Survival pack output was empty.");
  }
  return pack;
}

/** Handle the "when + role/company" message in the awaiting_survival flow. */
export async function handleSurvivalRequest(
  ctx: Context,
  text: string
): Promise<void> {
  const userId = ctx.from?.id;
  if (!userId) return;

  if (text.trim().length < 5) {
    await ctx.reply(
      "🚨 Tell me when the interview is and for what role/company.\n" +
        "Example: \"Tomorrow 10am, Junior Software Engineer at Brain Station\""
    );
    return;
  }

  await ctx.reply("🚨 Building your survival pack…");

  try {
    const profile = getCvProfile(userId)?.profile ?? null;
    const weaknesses = getTopWeaknesses(userId, 3).map((w) => w.tag);

    // We pass the user's whole message as both "when" and "role/company"
    // context — the model reads it as one natural description.
    const raw = await askGeminiJson(
      survivalPackPrompt(text, text, profile, weaknesses)
    );
    const pack = parseSurvivalPack(raw);

    const lines: string[] = ["🚨 INTERVIEW SURVIVAL PACK", ""];

    if (pack.revisionTopics.length > 0) {
      lines.push("📚 REVISE THESE FIRST");
      pack.revisionTopics.forEach((t, i) => lines.push(`${i + 1}. ${t}`));
      lines.push("");
    }

    if (pack.selfIntro) {
      lines.push("🎤 YOUR SELF-INTRO (practise this out loud)");
      lines.push(`"${pack.selfIntro}"`);
      lines.push("");
    }

    if (pack.checklist.length > 0) {
      lines.push("✅ CHECKLIST");
      pack.checklist.forEach((c) => lines.push(`• ${c}`));
      lines.push("");
    }

    await replyLong(ctx, lines.join("\n").trim());

    if (pack.rapidFireQuestions.length > 0) {
      await ctx.reply("⚡ Now rapid-fire practice — the most likely questions:");
      await startInterview(ctx, text, {
        mode: "survival",
        presetQuestions: pack.rapidFireQuestions.slice(0, 5),
      });
    } else {
      await ctx.reply("Type /start for the menu. Good luck tomorrow! 🍀");
    }
  } catch (err) {
    console.error("Survival pack failed:", err);
    await ctx.reply("😕 Sorry, I couldn't build the pack. Please send the details again.");
  }
}
