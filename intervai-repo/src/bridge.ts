/**
 * bridge.ts — the Bangla-to-English Bridge.
 *
 * Problem it solves: many Bangladeshi candidates UNDERSTAND the
 * answer but can't express it in English. Here they write the answer
 * in Bangla/Banglish, and the bot returns:
 *   - a simple, speakable English version (their own facts only —
 *     never invented experience),
 *   - a Bengali explanation of why that version works,
 *   - short speaking tips.
 */
import { Context } from "telegraf";
import { askGeminiJson } from "./gemini";
import { bridgePrompt } from "./prompts";
import { replyLong } from "./util";

interface BridgeResult {
  englishVersion: string;
  bengaliExplanation: string;
  sayItTips: string[];
}

function parseBridge(raw: unknown): BridgeResult {
  const obj = (raw ?? {}) as Record<string, unknown>;
  const result: BridgeResult = {
    englishVersion: String(obj.englishVersion ?? "").trim(),
    bengaliExplanation: String(obj.bengaliExplanation ?? "").trim(),
    sayItTips: Array.isArray(obj.sayItTips)
      ? obj.sayItTips.map((v) => String(v).trim()).filter(Boolean)
      : [],
  };
  if (!result.englishVersion) {
    throw new Error("Bridge output was empty.");
  }
  return result;
}

/** Handle a Bangla/Banglish text while in the "awaiting_bridge" flow. */
export async function handleBridge(ctx: Context, text: string): Promise<void> {
  if (text.trim().length < 10) {
    await ctx.reply(
      "✏️ Please write a fuller answer in Bangla or Banglish (at least a sentence or two), and I'll convert it."
    );
    return;
  }

  await ctx.reply("🌉 Converting your answer into simple English…");

  try {
    const raw = await askGeminiJson(bridgePrompt(text));
    const result = parseBridge(raw);

    const lines: string[] = [];
    lines.push("🗣️ Say it like this:");
    lines.push(`"${result.englishVersion}"`);
    lines.push("");
    if (result.bengaliExplanation) {
      lines.push("🇧🇩 কেন এটা ভালো:");
      lines.push(result.bengaliExplanation);
      lines.push("");
    }
    if (result.sayItTips.length > 0) {
      lines.push("💡 Speaking tips:");
      result.sayItTips.forEach((t) => lines.push(`• ${t}`));
    }

    await replyLong(ctx, lines.join("\n").trim());
    await ctx.reply(
      "Send another Bangla answer to convert it, or type /start for the menu."
    );
  } catch (err) {
    console.error("Bridge conversion failed:", err);
    await ctx.reply("😕 Sorry, the conversion failed. Please send the text again.");
  }
}
