# IntervAI 🤖🎤

**Practice like you're in a real interview. Know exactly where you stand.**

A Telegram bot that prepares Bangladeshi job seekers for real interviews — with **honest scoring, no flattery**. Generic AI chatbots forget you tomorrow and tell you what you want to hear. IntervAI remembers your CV, your scores and your weaknesses, and tells you what recruiters need to hear.

## Features (Phase 1)

| Feature | What it does |
| --- | --- |
| 📄 **CV Profiling** | Upload a PDF CV → structured candidate profile (skills, projects, experience, education) stored in SQLite + honest analysis incl. **Bangladesh-specific CV rules** (photo, NID, Father's Name, 1-vs-2-page norms, local HR habits). The profile powers everything else. |
| 🎤 **Mock Interview** | 5 questions generated from YOUR CV + chosen role. Answer by **text or voice note**. Every answer scored on a fixed **6-criteria rubric** (Relevance 20%, Structure 15%, Technical 25%, Examples 20%, Clarity 10%, Language 10%) with verdict bands (Not Interview Ready → Strong), fixed feedback format, **retry loop**, and **follow-up challenges** on weak answers. Voice answers also get a transcript + pace/filler-word report. |
| 🎯 **CV + Job Match** | Paste a job circular → **skill-by-skill** analysis (Meets / Partial / Missing + advice). Never just a meaningless percentage. |
| 🌉 **Bangla → English Bridge** | Write an answer in Bangla/Banglish → simple speakable English version + Bengali explanation. Never invents experience. |
| 🚨 **Interview Day Mode** | Interview tomorrow? Get a revision pack, polished self-intro, checklist + rapid-fire practice. |
| 🩺 **Post-Interview Debrief** | Report a real interview → per-answer scores, likely failure points, and the real questions saved to your drill list. |
| 📊 **Readiness Score** | Per-skill scores (content, English, structure, evidence, CV) tracked over time — see your progress (42 → 71) and recurring weaknesses with `/progress`. |
| 📅 **Daily Question** | Optional (`/daily`): one practice question per day, targeting your weaknesses. |

**The honesty rule:** the AI never flatters, never inflates scores, judges only what you actually said, explains every deduction, and always gives one concrete exercise. Feedback tone is configurable per user: **Direct** (default) or **Brutal** (`/tone`) — same facts, different delivery.

## Tech stack

- Node.js + TypeScript (strict mode)
- [Telegraf](https://telegraf.js.org/) (Telegram Bot API, long polling)
- Google Gemini API (`@google/generative-ai`, `gemini-1.5-flash` by default) — text, JSON mode, and audio input for voice notes
- `pdf-parse` for PDF text extraction
- `better-sqlite3` (SQLite: sessions, CV profiles, skill scores, weaknesses, drill questions)

## Project structure

```
intervai/
├── src/
│   ├── index.ts      # Bot setup, menus, command/message routing, daily scheduler
│   ├── cv.ts         # CV upload → profile + analysis; CV/Job matching
│   ├── interview.ts  # Mock interview engine (text + voice, follow-ups, retry)
│   ├── scoring.ts    # The honest rubric: weights, verdicts, formatting, voice metrics
│   ├── bridge.ts     # Bangla → English Bridge
│   ├── survival.ts   # Interview Day / Survival Mode
│   ├── debrief.ts    # Post-Interview Debrief
│   ├── progress.ts   # /progress (Readiness Score) + /drills
│   ├── daily.ts      # Optional daily practice question + scheduler
│   ├── gemini.ts     # The only file that talks to the Gemini API
│   ├── prompts.ts    # All AI prompts + the master honesty rules
│   ├── db.ts         # SQLite storage (sessions, profiles, scores, ...)
│   └── util.ts       # Long-message splitting, date helpers
├── .env.example      # Copy to .env and fill in your keys
├── package.json
└── tsconfig.json
```

## Setup

### 1. Get a Telegram bot token (BotFather)

1. Open Telegram and message [@BotFather](https://t.me/BotFather).
2. Send `/newbot`, choose a name (e.g. **IntervAI**) and a username (e.g. `IntervAIBot`).
3. BotFather gives you a token like `123456789:ABCdef...` — keep it secret.

### 2. Get a Gemini API key (free tier)

1. Go to [Google AI Studio](https://aistudio.google.com/apikey).
2. Sign in with a Google account and click **Create API key**.
3. The free tier is enough for personal/early use.

### 3. Configure environment variables

```bash
cp .env.example .env
```

Then edit `.env`:

```
BOT_TOKEN=<your BotFather token>
GEMINI_API_KEY=<your Gemini API key>
# Optional:
GEMINI_MODEL=gemini-1.5-flash
DB_PATH=./intervai.db
```

> ⚠️ Never commit your real `.env` to GitHub — it is already in `.gitignore`. Never paste tokens/keys into chat.

### 4. Install and run

```bash
npm install
npm run build   # compile TypeScript → dist/
npm start       # run the bot
```

For development with auto-restart:

```bash
npm run dev
```

The bot uses **long polling**, so it works from your laptop with no public server, domain or webhook needed. Just keep the process running and message your bot on Telegram.

## How to use

| Action | What happens |
| --- | --- |
| `/start` | Main menu |
| 📄 Scan my CV | Upload a **PDF** CV → profile + honest analysis + likely questions |
| 🎤 Mock Interview | Pick a role → 5 questions, text or 🎙️ voice answers → rubric scores + feedback → summary |
| 🎯 CV + Job Match | Paste a job circular → skill-by-skill match |
| 🌉 Bridge | Bangla/Banglish answer → simple English + Bengali explanation |
| 🚨 Interview Day Mode | When + role/company → survival pack + rapid-fire practice |
| 🩺 Debrief | Report a real interview → scores, failure points, drill list |
| `/progress` | Readiness Score, skill trends, recurring weaknesses |
| `/drills` | Your saved practice questions |
| `/tone` | Feedback tone: Direct / Brutal |
| `/daily` | Toggle the daily practice question |
| `/end` | Stop a mock interview early |
| `/help` | Usage instructions |

Notes:

- CV upload accepts **PDF only** (text-based PDFs; scanned images won't work). Max size 10 MB.
- Voice answers: Telegram voice notes (OGG) are sent to Gemini for transcription + evaluation. Pace/filler numbers are **estimates** from the transcript and are labelled as such.
- All user data (profile, scores, weaknesses) lives in one SQLite file (`intervai.db`) — the bot's memory.

## Deploy (go live 24/7)

The bot only needs an always-on Node.js process (long polling — no inbound ports, no webhook):

### Railway
1. Push this repo to GitHub.
2. [railway.app](https://railway.app) → **New Project → Deploy from GitHub repo**.
3. Build command: `npm run build` · Start command: `npm start`.
4. **Variables** tab: add `BOT_TOKEN` and `GEMINI_API_KEY` (paste them there yourself — never in chat or code).
5. Optional but recommended: add a **Volume** and set `DB_PATH=/data/intervai.db` so profiles/scores survive redeploys.

### Render
1. Push this repo to GitHub.
2. [render.com](https://render.com) → **New → Background Worker** (not Web Service — no HTTP port needed).
3. Build command: `npm install && npm run build` · Start command: `npm start`.
4. **Environment** tab: add `BOT_TOKEN` and `GEMINI_API_KEY`.
5. Note: Render's free disk is ephemeral — SQLite data resets on redeploy unless you attach a persistent disk and point `DB_PATH` at it.

### VPS / your own laptop
Clone the repo, `npm install && npm run build`, run `npm start` under a process manager like `pm2` (`pm2 start dist/index.js --name intervai`). The bot is online while the process runs.

> 📅 The daily question only sends while the bot process is running (it checks every 30 minutes). An always-on host is required for reliable daily delivery.

## Troubleshooting

- **Bot does not reply at all** — the bot uses long polling, so a Node.js process must be running (`npm start` or `npm run dev`). Check the terminal/host logs first, confirm `BOT_TOKEN` in `.env` is the token BotFather issued for this bot, and message the bot with `/start` again.
- **`409 Conflict: terminated by other getUpdates request`** — two copies of the bot are polling with the same token (for example, local `npm run dev` plus a deployed instance). Stop one of them; only one process may poll a token at a time.
- **Gemini errors (invalid API key / model not found / quota)** — verify `GEMINI_API_KEY` in `.env` (or in the host's Variables/Environment tab when deployed), and that `GEMINI_MODEL` names a model your key can access. Free-tier quota errors clear after the quota window resets; they are not fixed by restarting the bot.
- **CV upload rejected** — only text-based PDFs up to 10 MB are accepted. Scanned/image PDFs have no extractable text, so export the CV as a text PDF from your editor instead of uploading a photo/scan.
- **Voice answer not transcribed** — send a Telegram voice note (not an audio file attachment), keep it reasonably short, and check the Gemini key/quota above if text answers work but voice does not.
- **Profile/scores disappeared after redeploy** — SQLite lives in one file (`intervai.db`, or `DB_PATH`). On hosts with ephemeral disks (e.g. Render free tier) that file resets on redeploy; attach a persistent disk/volume and point `DB_PATH` at it (see Deploy).
- **Daily question did not arrive** — `/daily` only sends while the bot process is running, so it needs an always-on host for reliable delivery.
- **`better-sqlite3` install/build errors** — delete `node_modules`, reinstall with `npm install` on a supported Node.js LTS version, and make sure build tools are available if no prebuilt binary matches your platform.

## Honest limitations (Phase 1)

- **Not yet tested against live Telegram/Gemini** until real `BOT_TOKEN` + `GEMINI_API_KEY` are provided — build, smoke tests and DB/PDF checks pass, but do one real end-to-end test after deploying.
- Voice transcription quality depends on Gemini's handling of Telegram's OGG/Opus audio; pace/filler metrics are estimates.
- CV upload is PDF-only; scanned/image PDFs are rejected with a friendly message.
- No rate limiting or per-user usage caps yet — add before public promotion (also mind Gemini free-tier quotas).
- Scores come from an LLM applying a rubric; the overall number is computed deterministically from criterion scores, but criterion scores themselves are model judgements, not ground truth.

## Roadmap (from the product plans)

- **Phase 2:** Answer Truth Detector, Personal Experience Bank, Interview Pressure Test, BD company question bank, full Interview DNA.
- **Later:** Chrome extension (right-click "Prepare for this job" on BDJobs/LinkedIn), web dashboard, bKash/Nagad micro-payments (৳29–199 packs).

---

Built by MD Munjurul Islam. Know your weakness. Fix it before the interview.
