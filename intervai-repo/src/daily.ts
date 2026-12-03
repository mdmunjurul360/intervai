/**
 * daily.ts — the optional daily practice question.
 *
 * How it works:
 *   - /daily toggles opt-in (stored per user).
 *   - A lightweight scheduler (setInterval in index.ts) checks every
 *     30 minutes: for each opted-in user who hasn't received today's
 *     question yet, generate one (targeting their weaknesses / CV
 *     profile) and send it.
 *   - The user's reply is evaluated with the same honest rubric.
 *
 * HONEST LIMITATION: this is not a real cron system. Questions are
 * only sent while the bot process is running — so the host must be
 * always-on (a VPS, or Railway/Render worker). If the bot is offline
 * at check time, the question goes out at the next check that day.
 */
import { Context, Telegraf } from "telegraf";
import { askGemini, askGeminiJson } from "./gemini";
import { answerEvaluationPrompt, dailyQuestionPrompt } from "./prompts";
import {
  formatEvaluation,
  criteriaToSkills,
  parseEvaluation,
} from "./scoring";
import {
  getCvProfile,
  getDailyOptedInUsers,
  getSession,
  getTopWeaknesses,
  getUserSettings,
  recordSkillScores,
  recordWeaknesses,
  saveSession,
  saveUserSettings,
} from "./db";
import { replyLong, sendLong, todayKey } from "./util";

const DAILY_ROLE = "Daily practice";

/** /daily — toggle the daily question on/off. */
export async function handleDailyToggle(ctx: Context): Promise<void> {
  const userId = ctx.from?.id;
  if (!userId) return;

  const settings = getUserSettings(userId);
  settings.dailyOptIn = !settings.dailyOptIn;
  saveUserSettings(settings);

  await ctx.reply(
    settings.dailyOptIn
      ? "📅 Daily question ON. You'll get one practice question per day (while the bot is running). Answer it any time — it gets scored like a mock interview. /daily again to turn off."
      : "📅 Daily question OFF. Type /daily any time to turn it back on."
  );
}

/** Send today's question to one user (used by the scheduler). */
export async function sendDailyQuestion(
  bot: Telegraf,
  userId: number
): Promise<void> {
  const profile = getCvProfile(userId)?.profile ?? null;
  const weaknesses = getTopWeaknesses(userId, 3).map((w) => w.tag);

  const question = (
    await askGemini(dailyQuestionPrompt(profile, weaknesses))
  ).trim();

  const session = getSession(userId);
  // Don't interrupt an active interview/flow with a daily question.
  if (session.flow !== "idle") return;

  session.flow = "awaiting_daily_answer";
  session.data = { ...session.data, dailyQuestion: question };
  saveSession(session);

  const settings = getUserSettings(userId);
  settings.dailyLastSent = todayKey();
  saveUserSettings(settings);

  await sendLong(
    bot.telegram,
    userId,
    `📅 Today's practice question:\n\n❓ ${question}\n\nAnswer in your own words (text or voice note).`
  );
}

/**
 * Scheduler tick: send today's question to every opted-in user who
 * hasn't received it yet. Called on an interval from index.ts.
 */
export async function runDailyScheduler(bot: Telegraf): Promise<void> {
  const today = todayKey();
  for (const user of getDailyOptedInUsers()) {
    if (user.dailyLastSent === today) continue;
    try {
      await sendDailyQuestion(bot, user.userId);
    } catch (err) {
      // One user's failure (e.g. blocked the bot) must not stop the rest.
      console.error(`Daily question failed for user ${user.userId}:`, err);
    }
  }
}

/** Handle the user's answer to today's question. */
export async function handleDailyAnswer(
  ctx: Context,
  answerText: string
): Promise<void> {
  const userId = ctx.from?.id;
  if (!userId) return;

  const session = getSession(userId);
  const question = session.data.dailyQuestion;
  if (!question) {
    session.flow = "idle";
    saveSession(session);
    return;
  }

  await ctx.reply("🧐 Evaluating your answer…");
  try {
    const { tone } = getUserSettings(userId);
    const profile = getCvProfile(userId)?.profile ?? null;
    const raw = await askGeminiJson(
      answerEvaluationPrompt(DAILY_ROLE, question, answerText, tone, profile)
    );
    const evaluation = parseEvaluation(raw);

    recordSkillScores(userId, criteriaToSkills(evaluation.criteria), "daily");
    if (evaluation.weaknesses.length > 0) {
      recordWeaknesses(userId, evaluation.weaknesses);
    }

    await replyLong(ctx, formatEvaluation(evaluation));
    await ctx.reply("✅ Done for today. See your progress with /progress.");
  } catch (err) {
    console.error("Daily answer evaluation failed:", err);
    await ctx.reply("😕 I couldn't evaluate that. Please send your answer again.");
    return; // keep the flow so they can retry
  }

  session.flow = "idle";
  session.data = {};
  saveSession(session);
}
