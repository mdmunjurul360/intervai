/**
 * interview.ts — the Mock Interview engine (Phase 1).
 *
 * Flow:
 *   1. User picks a role (preset buttons or a custom typed role).
 *   2. Gemini generates 5 questions — grounded in the user's CV
 *      profile and known weaknesses when available.
 *   3. Bot asks one question at a time. The user answers by TEXT or
 *      by VOICE NOTE.
 *   4. Every answer is scored with the honest 6-criteria rubric
 *      (scoring.ts) — never flattery, always deductions explained.
 *   5. After feedback the user can tap "Answer again" (one retry per
 *      question) or "Next question". Weak answers (< 60) trigger ONE
 *      challenging follow-up question before moving on.
 *   6. Skill scores + weakness tags are recorded after every answer,
 *      feeding the Readiness Score and Weakness Tracker.
 *   7. At the end: an honest summary.
 *
 * Voice notes: downloaded from Telegram, sent to Gemini for verbatim
 * transcription + evaluation. Pace (words/min) and filler-word counts
 * are computed deterministically in scoring.ts from the transcript —
 * and labelled as estimates, because transcription is not perfect.
 *
 * State lives in the SQLite session (see db.ts).
 */
import { Context, Markup } from "telegraf";
import { askGemini, askGeminiJson, askGeminiWithAudio } from "./gemini";
import {
  answerEvaluationPrompt,
  followUpQuestionPrompt,
  interviewQuestionsPrompt,
  interviewSummaryPrompt,
  voiceEvaluationPrompt,
} from "./prompts";
import {
  Evaluation,
  computeVoiceMetrics,
  criteriaToSkills,
  formatEvaluation,
  formatVoiceMetrics,
  overallScore,
  parseEvaluation,
} from "./scoring";
import {
  Session,
  getCvProfile,
  getSession,
  getTopWeaknesses,
  getUserSettings,
  recordSkillScores,
  recordWeaknesses,
  resetSession,
  saveSession,
} from "./db";
import { replyLong } from "./util";

export const TOTAL_QUESTIONS = 5;
const MAX_VOICE_BYTES = 10 * 1024 * 1024; // 10 MB safety cap
const FOLLOW_UP_THRESHOLD = 60; // answers below this get challenged

// Preset roles shown as buttons. Callback data format: "role:<name>".
export const PRESET_ROLES = [
  "Software Engineer",
  "Frontend Developer",
  "Backend Developer",
  "Data / ML Engineer",
];

/** Inline keyboard for choosing an interview role. */
export function roleKeyboard() {
  return Markup.inlineKeyboard([
    ...PRESET_ROLES.map((role) => [
      Markup.button.callback(`💼 ${role}`, `role:${role}`),
    ]),
    [Markup.button.callback("✏️ Custom role…", "role:custom")],
  ]);
}

/** Buttons shown after each evaluation: retry once, or move on. */
function choiceKeyboard(canRetry: boolean, isLast: boolean) {
  const buttons = [];
  if (canRetry) buttons.push(Markup.button.callback("🔁 Answer again", "iv:retry"));
  buttons.push(
    Markup.button.callback(isLast ? "🏁 Finish" : "➡️ Next question", "iv:next")
  );
  return Markup.inlineKeyboard([buttons]);
}

/**
 * Start a mock interview.
 * `presetQuestions` is used by Survival Mode (rapid-fire list).
 */
export async function startInterview(
  ctx: Context,
  role: string,
  options: { mode?: "normal" | "survival"; presetQuestions?: string[] } = {}
): Promise<void> {
  const userId = ctx.from?.id;
  if (!userId) return;

  let questions = options.presetQuestions;
  if (!questions || questions.length === 0) {
    await ctx.reply(`🎤 Preparing your ${role} mock interview…`);
    try {
      const profile = getCvProfile(userId)?.profile ?? null;
      const weaknesses = getTopWeaknesses(userId, 3).map((w) => w.tag);
      const raw = await askGeminiJson(
        interviewQuestionsPrompt(role, profile, weaknesses)
      );
      questions = parseQuestions(raw);
    } catch (err) {
      console.error("Question generation failed:", err);
      await ctx.reply("😕 Sorry, I couldn't prepare the questions. Please try again.");
      return;
    }
  }

  const session = getSession(userId);
  session.flow = "interview";
  session.role = role;
  session.questions = questions;
  session.answers = [];
  session.scores = [];
  session.questionIndex = 0;
  session.data = { mode: options.mode ?? "normal", followUpScores: [] };
  saveSession(session);

  await ctx.reply(
    `✅ Interview started for: ${role}\n` +
      `I'll ask ${questions.length} questions, one at a time.\n` +
      `Answer by typing OR send a 🎙️ voice note — voice answers also get a delivery report.\n` +
      `Honest scoring, no flattery. Type /end any time to stop early.`
  );
  await askCurrentQuestion(ctx);
}

/** Send the current question to the user. */
export async function askCurrentQuestion(ctx: Context): Promise<void> {
  const userId = ctx.from?.id;
  if (!userId) return;

  const session = getSession(userId);
  const q = session.questions[session.questionIndex];
  if (!q) return;

  await ctx.reply(
    `❓ Question ${session.questionIndex + 1} of ${session.questions.length}:\n\n${q}`
  );
}

// ---------------------------------------------------------------------------
// Answer handling (shared by text + voice)
// ---------------------------------------------------------------------------

/** Record skill scores + weaknesses from one evaluation. */
function recordEvaluation(userId: number, evaluation: Evaluation, source: string): void {
  recordSkillScores(userId, criteriaToSkills(evaluation.criteria), source);
  if (evaluation.weaknesses.length > 0) {
    recordWeaknesses(userId, evaluation.weaknesses);
  }
}

/**
 * After an answer is evaluated: send feedback, then either show the
 * Retry/Next buttons (main answer) or advance (follow-up answer).
 */
async function afterEvaluation(
  ctx: Context,
  session: Session,
  evaluation: Evaluation,
  extraText?: string
): Promise<void> {
  const userId = session.userId;
  const score = overallScore(evaluation.criteria);
  const wasFollowUp = session.data.isFollowUp === true;

  recordEvaluation(userId, evaluation, wasFollowUp ? "follow_up" : "interview");

  if (wasFollowUp) {
    session.data.followUpScores = [...(session.data.followUpScores ?? []), score];
    session.data.isFollowUp = false;
  } else {
    // Main answer: store at this question's slot (a retry overwrites it).
    session.scores[session.questionIndex] = score;
  }
  session.data.lastScore = score;
  saveSession(session);

  const feedbackText = extraText
    ? `${formatEvaluation(evaluation)}\n\n${extraText}`
    : formatEvaluation(evaluation);
  await replyLong(ctx, feedbackText);

  if (wasFollowUp) {
    await advance(ctx);
    return;
  }

  const canRetry = (session.data.retriesUsed ?? 0) < 1;
  const isLast = session.questionIndex >= session.questions.length - 1;
  session.data.awaitingChoice = true;
  saveSession(session);
  await ctx.reply(
    canRetry
      ? "Want to try that answer again, or move on?"
      : "Ready for the next one?",
    choiceKeyboard(canRetry, isLast)
  );
}

/** Handle a TEXT answer during an interview. */
export async function handleAnswer(ctx: Context, answerText: string): Promise<void> {
  const userId = ctx.from?.id;
  if (!userId) return;

  const session = getSession(userId);
  if (session.flow !== "interview" || !session.role) return;

  if (session.data.awaitingChoice) {
    await ctx.reply("👆 Tap a button above: 🔁 Answer again or ➡️ Next question.");
    return;
  }

  const question = session.questions[session.questionIndex];
  if (!question) return;

  if (!session.data.isFollowUp) {
    session.answers[session.questionIndex] = answerText;
    saveSession(session);
  }

  await ctx.reply("🧐 Evaluating your answer…");
  try {
    const { tone } = getUserSettings(userId);
    const profile = getCvProfile(userId)?.profile ?? null;
    const raw = await askGeminiJson(
      answerEvaluationPrompt(session.role, question, answerText, tone, profile)
    );
    const evaluation = parseEvaluation(raw);
    await afterEvaluation(ctx, session, evaluation);
  } catch (err) {
    console.error("Answer evaluation failed:", err);
    await ctx.reply(
      "😕 I couldn't evaluate that answer right now. Please send it again."
    );
  }
}

/** Handle a VOICE answer during an interview. */
export async function handleVoiceAnswer(ctx: Context): Promise<void> {
  const userId = ctx.from?.id;
  const message = ctx.message;
  if (!userId || !message || !("voice" in message) || !message.voice) return;

  const session = getSession(userId);
  if (session.flow !== "interview" || !session.role) {
    await ctx.reply(
      "🎙️ Voice answers work inside a mock interview. Start one from the menu (/start)."
    );
    return;
  }

  if (session.data.awaitingChoice) {
    await ctx.reply("👆 Tap a button above: 🔁 Answer again or ➡️ Next question.");
    return;
  }

  const question = session.questions[session.questionIndex];
  if (!question) return;

  const voice = message.voice;
  if (voice.file_size && voice.file_size > MAX_VOICE_BYTES) {
    await ctx.reply("⚠️ That voice note is too large. Please keep answers under ~2 minutes.");
    return;
  }

  await ctx.reply("🎙️ Got your voice answer! Transcribing and evaluating…");

  try {
    // Download the voice file from Telegram.
    const fileLink = await ctx.telegram.getFileLink(voice.file_id);
    const response = await fetch(fileLink.toString());
    if (!response.ok) {
      throw new Error(`Telegram download failed (HTTP ${response.status})`);
    }
    const buffer = Buffer.from(await response.arrayBuffer());

    // Gemini transcribes + evaluates in one call.
    const { tone } = getUserSettings(userId);
    const profile = getCvProfile(userId)?.profile ?? null;
    const raw = await askGeminiWithAudio(
      voiceEvaluationPrompt(session.role, question, tone, profile),
      buffer,
      voice.mime_type ?? "audio/ogg"
    );
    const evaluation = parseEvaluation(raw);

    // Store the transcript as the answer text (for the summary).
    if (!session.data.isFollowUp) {
      session.answers[session.questionIndex] =
        evaluation.transcript ?? "(voice answer)";
      saveSession(session);
    }

    // Deterministic delivery metrics from the transcript.
    let extraText: string | undefined;
    if (evaluation.transcript) {
      const metrics = computeVoiceMetrics(
        evaluation.transcript,
        voice.duration ?? null
      );
      extraText =
        `📝 Transcript:\n"${evaluation.transcript}"\n\n` +
        formatVoiceMetrics(metrics);
    }

    await afterEvaluation(ctx, session, evaluation, extraText);
  } catch (err) {
    console.error("Voice evaluation failed:", err);
    await ctx.reply(
      "😕 I couldn't process that voice note. Please try again, or type your answer instead."
    );
  }
}

// ---------------------------------------------------------------------------
// Retry / Next buttons
// ---------------------------------------------------------------------------

/** User tapped "Answer again" — re-ask the same question (max 1 retry). */
export async function handleRetryChoice(ctx: Context): Promise<void> {
  const userId = ctx.from?.id;
  if (!userId) return;

  const session = getSession(userId);
  if (session.flow !== "interview" || !session.data.awaitingChoice) return;
  if ((session.data.retriesUsed ?? 0) >= 1) return;

  session.data.retriesUsed = (session.data.retriesUsed ?? 0) + 1;
  session.data.awaitingChoice = false;
  saveSession(session);

  await ctx.reply("🔁 Same question — answer again, better this time:");
  await askCurrentQuestion(ctx);
}

/** User tapped "Next question" — maybe challenge with a follow-up first. */
export async function handleNextChoice(ctx: Context): Promise<void> {
  const userId = ctx.from?.id;
  if (!userId) return;

  const session = getSession(userId);
  if (session.flow !== "interview" || !session.data.awaitingChoice || !session.role) {
    return;
  }
  session.data.awaitingChoice = false;
  saveSession(session);

  const lastScore = session.data.lastScore ?? 0;
  const question = session.questions[session.questionIndex];
  const answer = session.answers[session.questionIndex] ?? "";

  // Weak answer + no follow-up yet → challenge them like a real interviewer.
  if (lastScore < FOLLOW_UP_THRESHOLD && !session.data.followUpUsed && question) {
    try {
      const followUp = await askGemini(
        followUpQuestionPrompt(session.role, question, answer)
      );
      session.data.followUpUsed = true;
      session.data.isFollowUp = true;
      saveSession(session);
      await ctx.reply(`🔎 Follow-up:\n\n${followUp.trim()}`);
      return;
    } catch (err) {
      console.error("Follow-up generation failed:", err);
      // Fall through to advancing — a missing follow-up shouldn't stall the bot.
    }
  }

  await advance(ctx);
}

/** Move to the next question, or finish. */
async function advance(ctx: Context): Promise<void> {
  const userId = ctx.from?.id;
  if (!userId) return;

  const session = getSession(userId);
  session.questionIndex += 1;
  session.data.retriesUsed = 0;
  session.data.followUpUsed = false;
  session.data.isFollowUp = false;
  session.data.awaitingChoice = false;
  saveSession(session);

  if (session.questionIndex >= session.questions.length) {
    await finishInterview(ctx);
  } else {
    await askCurrentQuestion(ctx);
  }
}

// ---------------------------------------------------------------------------
// Finish + summary
// ---------------------------------------------------------------------------

/** End the interview (finished all questions, or user typed /end). */
export async function finishInterview(ctx: Context): Promise<void> {
  const userId = ctx.from?.id;
  if (!userId) return;

  const session = getSession(userId);
  const answeredCount = session.answers.filter(Boolean).length;
  if (!session.role || answeredCount === 0) {
    resetSession(userId);
    await ctx.reply("Interview ended. Type /start to go back to the menu.");
    return;
  }

  await ctx.reply("🏁 Interview finished! Writing your summary…");

  const answeredQuestions = session.questions.slice(0, session.answers.length);
  const mainScores = session.scores.filter((s) => typeof s === "number");
  const average =
    mainScores.length > 0
      ? Math.round(mainScores.reduce((a, b) => a + b, 0) / mainScores.length)
      : 0;

  try {
    const { tone } = getUserSettings(userId);
    const summary = await askGemini(
      interviewSummaryPrompt(
        session.role,
        answeredQuestions,
        session.answers,
        session.scores,
        tone
      )
    );
    await replyLong(ctx, `${summary}\n\n⭐ Overall average: ${average}/100`);
  } catch (err) {
    console.error("Summary generation failed:", err);
    await ctx.reply(
      `⭐ Overall average: ${average}/100\n\n(Summary unavailable right now — your per-question feedback above still counts!)`
    );
  }

  resetSession(userId);
  await ctx.reply(
    "📊 See your progress any time with /progress.\n" +
      "Type /start to scan a CV or start another interview. Good luck! 🍀"
  );
}

/** Parse Gemini's JSON-array reply into a list of questions. */
function parseQuestions(raw: unknown): string[] {
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    const cleaned = raw.replace(/```json|```/g, "").trim();
    parsed = JSON.parse(cleaned) as unknown;
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error("Gemini did not return a question list.");
  }
  return parsed.slice(0, TOTAL_QUESTIONS).map(String);
}
