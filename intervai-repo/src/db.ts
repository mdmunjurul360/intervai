/**
 * db.ts — SQLite storage for IntervAI (Phase 1).
 *
 * What this file does:
 *   Keeps everything the bot must remember between messages:
 *     - sessions      → where each user currently is in a flow
 *     - users         → per-user settings (feedback tone, daily opt-in)
 *     - cv_profiles   → the candidate profile built from their CV
 *     - skill_scores  → every skill score ever recorded (for trends)
 *     - weaknesses    → recurring weakness tags with counts
 *     - drill_questions → personal practice questions (from debriefs)
 *
 * Why SQLite:
 *   One file, no separate database server to install — perfect for
 *   a small bot. We use better-sqlite3, which is synchronous and simple.
 *
 * "Memory over time" is IntervAI's core edge (see PLAN_claude.md /
 * PLAN_chatgpt.md): ChatGPT forgets you tomorrow; this database
 * remembers your scores, weaknesses and CV profile forever.
 */
import Database from "better-sqlite3";
import path from "path";

// ---------------------------------------------------------------------------
// Session = one user's current state in the bot.
// ---------------------------------------------------------------------------
export type Flow =
  | "idle" // at main menu
  | "awaiting_cv" // waiting for a PDF upload
  | "awaiting_role" // waiting for a custom role name
  | "interview" // mid mock interview (text or voice answers)
  | "awaiting_job" // waiting for a pasted job circular
  | "awaiting_bridge" // waiting for a Bangla/Banglish answer to convert
  | "awaiting_survival" // waiting for interview date + role/company
  | "awaiting_debrief" // waiting for a real-interview report
  | "awaiting_daily_answer"; // waiting for the answer to today's question

/**
 * Extra per-flow state that doesn't deserve its own column.
 * Stored as JSON in sessions.data.
 */
export interface SessionData {
  /** Interview: true while waiting for the user to tap Retry/Next. */
  awaitingChoice?: boolean;
  /** Interview: score (0-100) of the most recent answer. */
  lastScore?: number;
  /** Interview: how many retries used on the current question (max 1). */
  retriesUsed?: number;
  /** Interview: true if a follow-up was already asked for this question. */
  followUpUsed?: boolean;
  /** Interview: true while the current question is a follow-up challenge. */
  isFollowUp?: boolean;
  /** Interview: follow-up scores, kept for the final summary. */
  followUpScores?: number[];
  /** Interview: "normal" mock or "survival" rapid-fire round. */
  mode?: "normal" | "survival";
  /** Daily: the question sent today. */
  dailyQuestion?: string;
}

export interface Session {
  userId: number;
  flow: Flow;
  role: string | null; // chosen interview role
  questionIndex: number; // 0-based index of the current question
  questions: string[]; // the interview questions
  answers: string[]; // the user's answers so far
  scores: number[]; // score (0-100) for each main answer so far
  data: SessionData; // extra state (see SessionData above)
  updatedAt: string;
}

// ---------------------------------------------------------------------------
// User settings
// ---------------------------------------------------------------------------
export type Tone = "direct" | "brutal";

export interface UserSettings {
  userId: number;
  /** Feedback tone: "direct" (default) or "brutal". Facts never change. */
  tone: Tone;
  /** Opted in to the daily practice question? */
  dailyOptIn: boolean;
  /** Last date (YYYY-MM-DD) a daily question was sent. */
  dailyLastSent: string | null;
}

// ---------------------------------------------------------------------------
// CV profile — built once from the uploaded CV, powers everything else.
// ---------------------------------------------------------------------------
export interface CvProfile {
  name?: string;
  summary: string;
  skills: string[];
  projects: { name: string; description: string; tech: string[] }[];
  experience: { title: string; organization?: string; period?: string; points: string[] }[];
  education: { degree: string; institution?: string; year?: string }[];
  /** 0-100 honest CV quality score from the analysis. */
  cvScore: number;
  /** BD-specific CV issues found (photo, NID, page count, ...). */
  bdIssues: string[];
  /** Likely interview questions for THIS candidate. */
  likelyQuestions: string[];
}

export interface StoredProfile {
  userId: number;
  profile: CvProfile;
  rawText: string; // truncated CV text (for job matching context)
  updatedAt: string;
}

// ---------------------------------------------------------------------------
// Skill scores — the Readiness Score system.
// ---------------------------------------------------------------------------
export type Skill =
  | "content" // technical/conceptual accuracy
  | "english" // language & delivery
  | "structure" // answer structure
  | "project_explanation" // examples & evidence
  | "cv"; // CV quality

export const SKILL_LABELS: Record<Skill, string> = {
  content: "Content / Technical",
  english: "English & Delivery",
  structure: "Answer Structure",
  project_explanation: "Examples & Evidence",
  cv: "CV Quality",
};

export interface SkillTrend {
  skill: Skill;
  first: number; // earliest recorded score
  latest: number; // most recent score
  count: number; // how many data points
}

// ---------------------------------------------------------------------------
// Database setup
// ---------------------------------------------------------------------------
const DB_PATH = process.env.DB_PATH || path.join(process.cwd(), "intervai.db");

const db = new Database(DB_PATH);
db.pragma("journal_mode = WAL");

db.exec(`
  CREATE TABLE IF NOT EXISTS sessions (
    user_id        INTEGER PRIMARY KEY,
    flow           TEXT NOT NULL DEFAULT 'idle',
    role           TEXT,
    question_index INTEGER NOT NULL DEFAULT 0,
    questions      TEXT NOT NULL DEFAULT '[]',
    answers        TEXT NOT NULL DEFAULT '[]',
    scores         TEXT NOT NULL DEFAULT '[]',
    data           TEXT NOT NULL DEFAULT '{}',
    updated_at     TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS users (
    user_id         INTEGER PRIMARY KEY,
    tone            TEXT NOT NULL DEFAULT 'direct',
    daily_opt_in    INTEGER NOT NULL DEFAULT 0,
    daily_last_sent TEXT,
    created_at      TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS cv_profiles (
    user_id     INTEGER PRIMARY KEY,
    profile     TEXT NOT NULL,
    raw_text    TEXT NOT NULL DEFAULT '',
    updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS skill_scores (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id     INTEGER NOT NULL,
    skill       TEXT NOT NULL,
    score       INTEGER NOT NULL,
    source      TEXT NOT NULL DEFAULT 'interview',
    recorded_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_skill_scores_user ON skill_scores(user_id, skill);

  CREATE TABLE IF NOT EXISTS weaknesses (
    user_id   INTEGER NOT NULL,
    tag       TEXT NOT NULL,
    count     INTEGER NOT NULL DEFAULT 1,
    last_seen TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (user_id, tag)
  );

  CREATE TABLE IF NOT EXISTS drill_questions (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL,
    question   TEXT NOT NULL,
    source     TEXT NOT NULL DEFAULT 'debrief',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

// Migration: older databases (pre-Phase-1) don't have sessions.data yet.
const sessionColumns = db.prepare("PRAGMA table_info(sessions)").all() as {
  name: string;
}[];
if (!sessionColumns.some((c) => c.name === "data")) {
  db.exec("ALTER TABLE sessions ADD COLUMN data TEXT NOT NULL DEFAULT '{}'");
}

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------
interface SessionRow {
  user_id: number;
  flow: string;
  role: string | null;
  question_index: number;
  questions: string;
  answers: string;
  scores: string;
  data: string;
  updated_at: string;
}

function rowToSession(row: SessionRow): Session {
  return {
    userId: row.user_id,
    flow: row.flow as Flow,
    role: row.role,
    questionIndex: row.question_index,
    questions: JSON.parse(row.questions) as string[],
    answers: JSON.parse(row.answers) as string[],
    scores: JSON.parse(row.scores) as number[],
    data: JSON.parse(row.data || "{}") as SessionData,
    updatedAt: row.updated_at,
  };
}

/** Get a user's session, creating a fresh one if they are new. */
export function getSession(userId: number): Session {
  const row = db
    .prepare("SELECT * FROM sessions WHERE user_id = ?")
    .get(userId) as SessionRow | undefined;

  if (row) return rowToSession(row);

  db.prepare("INSERT INTO sessions (user_id) VALUES (?)").run(userId);
  return {
    userId,
    flow: "idle",
    role: null,
    questionIndex: 0,
    questions: [],
    answers: [],
    scores: [],
    data: {},
    updatedAt: new Date().toISOString(),
  };
}

/** Save (insert or replace) a user's session. */
export function saveSession(session: Session): void {
  db.prepare(
    `INSERT INTO sessions (user_id, flow, role, question_index, questions, answers, scores, data, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(user_id) DO UPDATE SET
       flow = excluded.flow,
       role = excluded.role,
       question_index = excluded.question_index,
       questions = excluded.questions,
       answers = excluded.answers,
       scores = excluded.scores,
       data = excluded.data,
       updated_at = excluded.updated_at`
  ).run(
    session.userId,
    session.flow,
    session.role,
    session.questionIndex,
    JSON.stringify(session.questions),
    JSON.stringify(session.answers),
    JSON.stringify(session.scores),
    JSON.stringify(session.data)
  );
}

/** Reset a user back to the main menu state. */
export function resetSession(userId: number): void {
  saveSession({
    userId,
    flow: "idle",
    role: null,
    questionIndex: 0,
    questions: [],
    answers: [],
    scores: [],
    data: {},
    updatedAt: new Date().toISOString(),
  });
}

// ---------------------------------------------------------------------------
// User settings (tone, daily opt-in)
// ---------------------------------------------------------------------------
interface UserRow {
  user_id: number;
  tone: string;
  daily_opt_in: number;
  daily_last_sent: string | null;
}

export function getUserSettings(userId: number): UserSettings {
  const row = db
    .prepare("SELECT * FROM users WHERE user_id = ?")
    .get(userId) as UserRow | undefined;
  if (row) {
    return {
      userId: row.user_id,
      tone: row.tone === "brutal" ? "brutal" : "direct",
      dailyOptIn: row.daily_opt_in === 1,
      dailyLastSent: row.daily_last_sent,
    };
  }
  db.prepare("INSERT INTO users (user_id) VALUES (?)").run(userId);
  return { userId, tone: "direct", dailyOptIn: false, dailyLastSent: null };
}

export function saveUserSettings(settings: UserSettings): void {
  db.prepare(
    `INSERT INTO users (user_id, tone, daily_opt_in, daily_last_sent)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET
       tone = excluded.tone,
       daily_opt_in = excluded.daily_opt_in,
       daily_last_sent = excluded.daily_last_sent`
  ).run(
    settings.userId,
    settings.tone,
    settings.dailyOptIn ? 1 : 0,
    settings.dailyLastSent
  );
}

/** All users who opted in to the daily question (for the scheduler). */
export function getDailyOptedInUsers(): UserSettings[] {
  const rows = db
    .prepare("SELECT * FROM users WHERE daily_opt_in = 1")
    .all() as UserRow[];
  return rows.map((row) => ({
    userId: row.user_id,
    tone: row.tone === "brutal" ? "brutal" : "direct",
    dailyOptIn: true,
    dailyLastSent: row.daily_last_sent,
  }));
}

// ---------------------------------------------------------------------------
// CV profiles
// ---------------------------------------------------------------------------
export function saveCvProfile(userId: number, profile: CvProfile, rawText: string): void {
  db.prepare(
    `INSERT INTO cv_profiles (user_id, profile, raw_text, updated_at)
     VALUES (?, ?, ?, datetime('now'))
     ON CONFLICT(user_id) DO UPDATE SET
       profile = excluded.profile,
       raw_text = excluded.raw_text,
       updated_at = excluded.updated_at`
  ).run(userId, JSON.stringify(profile), rawText);
}

export function getCvProfile(userId: number): StoredProfile | null {
  const row = db
    .prepare("SELECT * FROM cv_profiles WHERE user_id = ?")
    .get(userId) as
    | { user_id: number; profile: string; raw_text: string; updated_at: string }
    | undefined;
  if (!row) return null;
  return {
    userId: row.user_id,
    profile: JSON.parse(row.profile) as CvProfile,
    rawText: row.raw_text,
    updatedAt: row.updated_at,
  };
}

// ---------------------------------------------------------------------------
// Skill scores + Readiness Score
// ---------------------------------------------------------------------------

/** Record one skill score (0-100). Append-only — history powers trends. */
export function recordSkillScore(
  userId: number,
  skill: Skill,
  score: number,
  source: string = "interview"
): void {
  const clamped = Math.max(0, Math.min(100, Math.round(score)));
  db.prepare(
    "INSERT INTO skill_scores (user_id, skill, score, source) VALUES (?, ?, ?, ?)"
  ).run(userId, skill, clamped, source);
}

/** Record several skill scores at once (e.g. after one evaluation). */
export function recordSkillScores(
  userId: number,
  scores: Partial<Record<Skill, number>>,
  source: string = "interview"
): void {
  const insert = db.prepare(
    "INSERT INTO skill_scores (user_id, skill, score, source) VALUES (?, ?, ?, ?)"
  );
  const tx = db.transaction((entries: [Skill, number][]) => {
    for (const [skill, score] of entries) {
      insert.run(userId, skill, Math.max(0, Math.min(100, Math.round(score))), source);
    }
  });
  tx(Object.entries(scores) as [Skill, number][]);
}

/** Per-skill trend: earliest score, latest score, number of data points. */
export function getSkillTrends(userId: number): SkillTrend[] {
  const skills: Skill[] = [
    "content",
    "english",
    "structure",
    "project_explanation",
    "cv",
  ];
  const trends: SkillTrend[] = [];
  for (const skill of skills) {
    const rows = db
      .prepare(
        "SELECT score FROM skill_scores WHERE user_id = ? AND skill = ? ORDER BY id ASC"
      )
      .all(userId, skill) as { score: number }[];
    if (rows.length === 0) continue;
    trends.push({
      skill,
      first: rows[0].score,
      latest: rows[rows.length - 1].score,
      count: rows.length,
    });
  }
  return trends;
}

/**
 * Readiness Score = average of the latest score of each tracked skill.
 * Returns null if the user has no scores yet.
 * `atStart` uses each skill's FIRST score, so progress can be shown
 * as e.g. "Readiness: 42 → 71".
 */
export function getReadiness(userId: number): { now: number; atStart: number } | null {
  const trends = getSkillTrends(userId);
  if (trends.length === 0) return null;
  const now = Math.round(
    trends.reduce((sum, t) => sum + t.latest, 0) / trends.length
  );
  const atStart = Math.round(
    trends.reduce((sum, t) => sum + t.first, 0) / trends.length
  );
  return { now, atStart };
}

// ---------------------------------------------------------------------------
// Weakness tracker
// ---------------------------------------------------------------------------

/** Normalise a weakness tag so "No Examples" and "no examples" merge. */
function normaliseTag(tag: string): string {
  return tag.trim().toLowerCase().replace(/\s+/g, " ").slice(0, 80);
}

/** Record weakness tags from one evaluation (increments counts). */
export function recordWeaknesses(userId: number, tags: string[]): void {
  const upsert = db.prepare(
    `INSERT INTO weaknesses (user_id, tag, count, last_seen)
     VALUES (?, ?, 1, datetime('now'))
     ON CONFLICT(user_id, tag) DO UPDATE SET
       count = count + 1,
       last_seen = datetime('now')`
  );
  const tx = db.transaction((list: string[]) => {
    for (const tag of list) {
      const clean = normaliseTag(tag);
      if (clean) upsert.run(userId, clean);
    }
  });
  tx(tags);
}

/** Top recurring weaknesses, most frequent first. */
export function getTopWeaknesses(
  userId: number,
  limit: number = 5
): { tag: string; count: number }[] {
  return db
    .prepare(
      "SELECT tag, count FROM weaknesses WHERE user_id = ? ORDER BY count DESC, last_seen DESC LIMIT ?"
    )
    .all(userId, limit) as { tag: string; count: number }[];
}

// ---------------------------------------------------------------------------
// Drill questions (personal practice list, mainly from debriefs)
// ---------------------------------------------------------------------------
export function addDrillQuestions(
  userId: number,
  questions: string[],
  source: string = "debrief"
): void {
  const insert = db.prepare(
    "INSERT INTO drill_questions (user_id, question, source) VALUES (?, ?, ?)"
  );
  const tx = db.transaction((list: string[]) => {
    for (const q of list) {
      const clean = q.trim();
      if (clean) insert.run(userId, clean, source);
    }
  });
  tx(questions);
}

export function getDrillQuestions(
  userId: number,
  limit: number = 20
): { question: string; source: string; createdAt: string }[] {
  const rows = db
    .prepare(
      "SELECT question, source, created_at FROM drill_questions WHERE user_id = ? ORDER BY id DESC LIMIT ?"
    )
    .all(userId, limit) as { question: string; source: string; created_at: string }[];
  return rows.map((r) => ({
    question: r.question,
    source: r.source,
    createdAt: r.created_at,
  }));
}

export default db;
