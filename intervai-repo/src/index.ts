/**
 * index.ts — IntervAI entry point: bot setup, menus and routing.
 *
 * What this file does:
 *   - Loads .env, checks required variables (fails clearly if missing).
 *   - Creates the Telegraf bot (long-polling mode — no webhook server).
 *   - Routes commands/buttons/messages to the feature modules:
 *       cv.ts        → CV profiling + CV/Job matching
 *       interview.ts → mock interviews (text + voice, honest rubric)
 *       bridge.ts    → Bangla-to-English Bridge
 *       survival.ts  → Interview Day / Survival Mode
 *       debrief.ts   → Post-Interview Debrief
 *       progress.ts  → /progress + /drills
 *       daily.ts     → optional daily practice question
 *       db.ts        → SQLite storage (sessions, profiles, scores)
 *   - Runs the daily-question scheduler tick every 30 minutes.
 */
import "dotenv/config";
import { Telegraf, Markup } from "telegraf";
import {
  getSession,
  getUserSettings,
  resetSession,
  saveSession,
  saveUserSettings,
} from "./db";
import { handleCvUpload, handleJobMatch } from "./cv";
import {
  roleKeyboard,
  startInterview,
  handleAnswer,
  handleVoiceAnswer,
  handleRetryChoice,
  handleNextChoice,
  finishInterview,
} from "./interview";
import { handleBridge } from "./bridge";
import { handleSurvivalRequest } from "./survival";
import { handleDebrief } from "./debrief";
import { handleProgress, handleDrills } from "./progress";
import { handleDailyToggle, handleDailyAnswer, runDailyScheduler } from "./daily";

// ---------------------------------------------------------------------------
// Config check — fail with a clear message instead of a cryptic crash.
// ---------------------------------------------------------------------------
const BOT_TOKEN = process.env.BOT_TOKEN;
if (!BOT_TOKEN) {
  console.error(
    "❌ BOT_TOKEN is missing. Copy .env.example to .env and add your bot token from @BotFather on Telegram."
  );
  process.exit(1);
}
if (!process.env.GEMINI_API_KEY) {
  console.error(
    "❌ GEMINI_API_KEY is missing. Copy .env.example to .env and add your key from https://aistudio.google.com/apikey"
  );
  process.exit(1);
}

const bot = new Telegraf(BOT_TOKEN);

// Main menu keyboard.
function mainMenu() {
  return Markup.inlineKeyboard([
    [Markup.button.callback("📄 Scan my CV", "menu:cv")],
    [Markup.button.callback("🎤 Mock Interview", "menu:interview")],
    [Markup.button.callback("🎯 CV + Job Match", "menu:job")],
    [Markup.button.callback("🌉 Bangla → English Bridge", "menu:bridge")],
    [Markup.button.callback("🚨 Interview Day Mode", "menu:survival")],
    [Markup.button.callback("🩺 Post-Interview Debrief", "menu:debrief")],
    [
      Markup.button.callback("📊 My Progress", "menu:progress"),
      Markup.button.callback("❓ Help", "menu:help"),
    ],
  ]);
}

const WELCOME_TEXT =
  "👋 Welcome to IntervAI!\n\n" +
  "Practice like you're in a real interview. Know exactly where you stand.\n" +
  "I don't flatter — I evaluate. Honest scores, real feedback.\n\n" +
  "📄 Scan my CV — build your candidate profile\n" +
  "🎤 Mock Interview — text or voice answers, honest rubric scoring\n" +
  "🎯 CV + Job Match — skill-by-skill vs a job circular\n" +
  "🌉 Bangla → English Bridge — say your answer in simple English\n" +
  "🚨 Interview Day Mode — last-minute survival pack\n" +
  "🩺 Post-Interview Debrief — learn from a real interview\n" +
  "📊 My Progress — Readiness Score + weaknesses\n\n" +
  "Choose an option below:";

const HELP_TEXT =
  "❓ How to use IntervAI\n\n" +
  "📄 Scan my CV\n" +
  "Upload your CV as a PDF. I build your candidate profile (skills, projects, experience) " +
  "and check Bangladesh-specific CV rules. Your profile then powers mock interviews and job matching. " +
  "(PDF only — DOCX and scanned images aren't supported yet.)\n\n" +
  "🎤 Mock Interview\n" +
  "Pick a role. I ask 5 questions (from YOUR CV if you've uploaded one). " +
  "Answer by typing or send a 🎙️ voice note. Every answer is scored on a 6-criteria rubric " +
  "(0-100) with honest feedback — no flattery. You can retry each answer once. " +
  "Weak answers get a follow-up challenge, like a real interviewer.\n\n" +
  "🎯 CV + Job Match\n" +
  "Paste a job circular. You get a skill-by-skill analysis (Meets / Partial / Missing) — not a meaningless percentage.\n\n" +
  "🌉 Bangla → English Bridge\n" +
  "Write your answer in Bangla/Banglish. I return a simple English version you can actually say, " +
  "with a Bengali explanation. I never invent experience for you.\n\n" +
  "🚨 Interview Day Mode\n" +
  "Tell me when your interview is and for what role/company. You get a revision pack, " +
  "a polished self-intro, a checklist, and rapid-fire practice.\n\n" +
  "🩺 Post-Interview Debrief\n" +
  "After a real interview, tell me what happened. I score your answers, show where you " +
  "likely lost marks, and save the real questions to your drill list (/drills).\n\n" +
  "Commands:\n" +
  "/start — main menu\n" +
  "/progress — Readiness Score + skill trends + weaknesses\n" +
  "/drills — your personal practice questions\n" +
  "/tone — feedback tone: Direct (default) or Brutal\n" +
  "/daily — toggle the daily practice question\n" +
  "/end — stop a mock interview early\n" +
  "/help — this message\n\n" +
  "Know your weakness. Fix it before the interview. 🍀";

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------
bot.start(async (ctx) => {
  if (ctx.from) resetSession(ctx.from.id);
  await ctx.reply(WELCOME_TEXT, mainMenu());
});

bot.help(async (ctx) => {
  await ctx.reply(HELP_TEXT);
});

bot.command("menu", async (ctx) => {
  await ctx.reply("Main menu:", mainMenu());
});

bot.command("end", async (ctx) => {
  const userId = ctx.from?.id;
  if (!userId) return;
  const session = getSession(userId);
  if (session.flow === "interview") {
    await finishInterview(ctx);
  } else {
    resetSession(userId);
    await ctx.reply("Okay, back to the menu.", mainMenu());
  }
});

bot.command("progress", handleProgress);
bot.command("drills", handleDrills);
bot.command("daily", handleDailyToggle);

bot.command("tone", async (ctx) => {
  const userId = ctx.from?.id;
  if (!userId) return;
  const { tone } = getUserSettings(userId);
  await ctx.reply(
    `🎚️ Feedback tone is currently: ${tone === "brutal" ? "Brutal" : "Direct"}\n\n` +
      "Direct = plain and factual, no sugar-coating.\n" +
      "Brutal = same facts, harsher wording.\n" +
      "Scores never change — only delivery.",
    Markup.inlineKeyboard([
      [
        Markup.button.callback("🎚️ Direct", "tone:direct"),
        Markup.button.callback("🔥 Brutal", "tone:brutal"),
      ],
    ])
  );
});

bot.command("bridge", async (ctx) => {
  const userId = ctx.from?.id;
  if (!userId) return;
  const session = getSession(userId);
  session.flow = "awaiting_bridge";
  saveSession(session);
  await ctx.reply(
    "🌉 Write your answer in Bangla or Banglish — I'll convert it into simple, speakable English."
  );
});

bot.command("job", async (ctx) => {
  const userId = ctx.from?.id;
  if (!userId) return;
  const session = getSession(userId);
  session.flow = "awaiting_job";
  saveSession(session);
  await ctx.reply("🎯 Paste the full job circular / job description now.");
});

bot.command("survival", async (ctx) => {
  const userId = ctx.from?.id;
  if (!userId) return;
  const session = getSession(userId);
  session.flow = "awaiting_survival";
  saveSession(session);
  await ctx.reply(
    "🚨 When is your interview, and for what role/company?\n" +
      "Example: \"Tomorrow 10am, Junior Software Engineer at Brain Station\""
  );
});

bot.command("debrief", async (ctx) => {
  const userId = ctx.from?.id;
  if (!userId) return;
  const session = getSession(userId);
  session.flow = "awaiting_debrief";
  saveSession(session);
  await ctx.reply(
    "🩺 Tell me about your real interview: company/role, the questions asked, and what you answered. One detailed message is perfect."
  );
});

// ---------------------------------------------------------------------------
// Menu buttons
// ---------------------------------------------------------------------------
bot.action("menu:cv", async (ctx) => {
  await ctx.answerCbQuery();
  const userId = ctx.from?.id;
  if (!userId) return;
  const session = getSession(userId);
  session.flow = "awaiting_cv";
  saveSession(session);
  await ctx.reply("📄 Please upload your CV as a PDF file now.");
});

bot.action("menu:interview", async (ctx) => {
  await ctx.answerCbQuery();
  await ctx.reply("🎤 Which role are you preparing for?", roleKeyboard());
});

bot.action("menu:job", async (ctx) => {
  await ctx.answerCbQuery();
  const userId = ctx.from?.id;
  if (!userId) return;
  const session = getSession(userId);
  session.flow = "awaiting_job";
  saveSession(session);
  await ctx.reply("🎯 Paste the full job circular / job description now.");
});

bot.action("menu:bridge", async (ctx) => {
  await ctx.answerCbQuery();
  const userId = ctx.from?.id;
  if (!userId) return;
  const session = getSession(userId);
  session.flow = "awaiting_bridge";
  saveSession(session);
  await ctx.reply(
    "🌉 Write your answer in Bangla or Banglish — I'll convert it into simple, speakable English."
  );
});

bot.action("menu:survival", async (ctx) => {
  await ctx.answerCbQuery();
  const userId = ctx.from?.id;
  if (!userId) return;
  const session = getSession(userId);
  session.flow = "awaiting_survival";
  saveSession(session);
  await ctx.reply(
    "🚨 When is your interview, and for what role/company?\n" +
      "Example: \"Tomorrow 10am, Junior Software Engineer at Brain Station\""
  );
});

bot.action("menu:debrief", async (ctx) => {
  await ctx.answerCbQuery();
  const userId = ctx.from?.id;
  if (!userId) return;
  const session = getSession(userId);
  session.flow = "awaiting_debrief";
  saveSession(session);
  await ctx.reply(
    "🩺 Tell me about your real interview: company/role, the questions asked, and what you answered. One detailed message is perfect."
  );
});

bot.action("menu:progress", async (ctx) => {
  await ctx.answerCbQuery();
  await handleProgress(ctx);
});

bot.action("menu:help", async (ctx) => {
  await ctx.answerCbQuery();
  await ctx.reply(HELP_TEXT);
});

// Tone buttons: "tone:direct" | "tone:brutal".
bot.action(/^tone:(direct|brutal)$/, async (ctx) => {
  await ctx.answerCbQuery();
  const userId = ctx.from?.id;
  if (!userId) return;
  const settings = getUserSettings(userId);
  settings.tone = ctx.match[1] === "brutal" ? "brutal" : "direct";
  saveUserSettings(settings);
  await ctx.reply(
    settings.tone === "brutal"
      ? "🔥 Tone set to Brutal. Same honest scores, harsher delivery. You asked for it."
      : "🎚️ Tone set to Direct. Plain facts, no sugar-coating."
  );
});

// Role buttons: "role:<name>" or "role:custom".
bot.action(/^role:(.+)$/, async (ctx) => {
  await ctx.answerCbQuery();
  const userId = ctx.from?.id;
  if (!userId) return;
  const role = ctx.match[1];

  if (role === "custom") {
    const session = getSession(userId);
    session.flow = "awaiting_role";
    saveSession(session);
    await ctx.reply("✏️ Type the role name (e.g. \"QA Engineer\" or \"Product Manager\"):");
    return;
  }

  await startInterview(ctx, role);
});

// Interview choice buttons.
bot.action("iv:retry", async (ctx) => {
  await ctx.answerCbQuery();
  await handleRetryChoice(ctx);
});

bot.action("iv:next", async (ctx) => {
  await ctx.answerCbQuery();
  await handleNextChoice(ctx);
});

// ---------------------------------------------------------------------------
// Document uploads (CV PDFs)
// ---------------------------------------------------------------------------
bot.on("document", async (ctx) => {
  const userId = ctx.from?.id;
  if (!userId) return;
  const session = getSession(userId);

  if (session.flow === "awaiting_cv") {
    await handleCvUpload(ctx);
    resetSession(userId);
  } else {
    await ctx.reply(
      "📄 Want me to scan that? Tap \"Scan my CV\" in the menu first (/start)."
    );
  }
});

// ---------------------------------------------------------------------------
// Voice notes (interview answers)
// ---------------------------------------------------------------------------
bot.on("voice", async (ctx) => {
  await handleVoiceAnswer(ctx);
});

// ---------------------------------------------------------------------------
// Plain text messages — routed by the user's current flow.
// ---------------------------------------------------------------------------
bot.on("text", async (ctx) => {
  const userId = ctx.from?.id;
  if (!userId) return;
  const text = ctx.message.text.trim();
  if (text.startsWith("/")) return; // commands are handled above

  const session = getSession(userId);

  switch (session.flow) {
    case "awaiting_role": {
      if (text.length < 2 || text.length > 80) {
        await ctx.reply("Please type a short role name (e.g. \"QA Engineer\").");
        return;
      }
      await startInterview(ctx, text);
      return;
    }
    case "interview":
      await handleAnswer(ctx, text);
      return;
    case "awaiting_cv":
      await ctx.reply("📄 I'm waiting for your CV — please upload it as a PDF file.");
      return;
    case "awaiting_job":
      await handleJobMatch(ctx, text);
      resetSession(userId);
      return;
    case "awaiting_bridge":
      await handleBridge(ctx, text);
      return; // stay in bridge mode for follow-up conversions
    case "awaiting_survival":
      await handleSurvivalRequest(ctx, text);
      return; // survival handler starts the rapid-fire interview itself
    case "awaiting_debrief":
      await handleDebrief(ctx, text);
      resetSession(userId);
      return;
    case "awaiting_daily_answer":
      await handleDailyAnswer(ctx, text);
      return;
    default:
      await ctx.reply("👋 Hi! Use the menu to get started:", mainMenu());
  }
});

// Global error handler — log it, tell the user, keep the bot alive.
bot.catch((err, ctx) => {
  console.error("Bot error:", err);
  ctx
    .reply("😕 Something went wrong on my side. Please try /start again.")
    .catch(() => undefined);
});

// ---------------------------------------------------------------------------
// Daily-question scheduler — checks every 30 minutes.
// (Only works while this process is running; see daily.ts.)
// ---------------------------------------------------------------------------
const DAILY_CHECK_MS = 30 * 60 * 1000;
setInterval(() => {
  runDailyScheduler(bot).catch((err) =>
    console.error("Daily scheduler failed:", err)
  );
}, DAILY_CHECK_MS);

// ---------------------------------------------------------------------------
// Launch (long polling — no public server or webhook needed)
// ---------------------------------------------------------------------------
bot
  .launch()
  .then(() => console.log("✅ IntervAI is running (long polling). Press Ctrl+C to stop."))
  .catch((err) => {
    console.error("❌ Failed to launch IntervAI:", err);
    process.exit(1);
  });

// Graceful shutdown.
process.once("SIGINT", () => bot.stop("SIGINT"));
process.once("SIGTERM", () => bot.stop("SIGTERM"));
