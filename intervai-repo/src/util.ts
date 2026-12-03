/**
 * util.ts — small shared helpers.
 */
import { Context } from "telegraf";

// Telegram rejects messages longer than 4096 characters.
const TELEGRAM_LIMIT = 4096;

/** Split a long text into Telegram-safe chunks (prefers line breaks). */
export function splitMessage(text: string): string[] {
  if (text.length <= TELEGRAM_LIMIT) return [text];

  const chunks: string[] = [];
  let rest = text;
  while (rest.length > TELEGRAM_LIMIT) {
    let cut = rest.lastIndexOf("\n", TELEGRAM_LIMIT);
    if (cut < TELEGRAM_LIMIT * 0.5) cut = TELEGRAM_LIMIT; // no good break — hard cut
    chunks.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\n+/, "");
  }
  if (rest) chunks.push(rest);
  return chunks;
}

/** Reply with a possibly-long text, split into multiple messages. */
export async function replyLong(ctx: Context, text: string): Promise<void> {
  for (const chunk of splitMessage(text)) {
    await ctx.reply(chunk);
  }
}

/** Send a possibly-long text to a chat id (used by the daily scheduler). */
export async function sendLong(
  telegram: Context["telegram"],
  chatId: number,
  text: string
): Promise<void> {
  for (const chunk of splitMessage(text)) {
    await telegram.sendMessage(chatId, chunk);
  }
}

/** Today's date as YYYY-MM-DD in local time (for the daily question). */
export function todayKey(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}
