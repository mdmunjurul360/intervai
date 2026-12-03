# IntervAI — Chrome Extension (Phase 1)

Interview preparation assistant by **MD Munjurul Islam**. Honest AI interview training for Bangladeshi job seekers, powered by Google Gemini.

> **We don't flatter. We evaluate.** IntervAI never tells you a weak answer is good. Every answer is scored on a fixed 6-criteria rubric so you know exactly where you stand.

This is the Chrome extension version of IntervAI. The Telegram bot version runs the **same honest engine** (same rubric, verdict bands and feedback format) — one product, two interfaces: phone users use Telegram, desktop users use this extension.

## Features (Phase 1)

- **📄 CV tab — candidate profiling** — paste CV text, upload a `.txt`/`.pdf`, or **drag & drop** the file. Gemini builds a stored candidate profile (skills, projects, strengths, honest gaps), runs **Bangladesh-specific CV checks** (photo, NID/personal data, Father's Name-style sections, length, objective, references, contact details), and lists likely interview questions. The saved profile powers the other tabs. PDF text is extracted on your own device with the bundled pdf.js library.
- **🎤 Mock Interview** — pick a role (or custom). Questions are generated from **your own CV profile** when saved. Every answer is scored with the honest engine:
  - 6-criteria rubric — Relevance 20%, Structure 15%, Technical accuracy 25%, Examples & evidence 20%, Clarity 10%, Language & delivery 10% (weighted overall calculated in code, not by the AI).
  - Verdict bands — 0–39 Not Interview Ready · 40–59 Weak · 60–74 Developing · 75–89 Interview Ready · 90–100 Strong.
  - Fixed feedback format — score → what went wrong → what a recruiter thinks → how to improve → one exercise → **retry the same question** and see your score change.
  - Progress is saved, so closing the popup doesn't lose your interview.
- **🌉 Bangla-to-English Bridge** — write your answer in Bangla/Banglish; get simple, natural, *sayable* English plus a short Bengali explanation of what changed. It never invents experience you don't have.
- **🎯 Job Match** — paste a job circular → skill-by-skill **Meets / Partial / Missing** analysis against your CV profile (not just a percentage), quick wins vs longer-term gaps, and likely questions from that employer.
- **🖱️ Right-click job prep** — select job text on any page (BDJobs, LinkedIn, anywhere) → right-click → **"Prepare for this job with IntervAI"** → the popup opens with the text loaded in Job Match.
- **⚡ Interview Day Mode** — revision pack for a role/date (topics to revise, a 60-second self-intro drafted from your profile, warm-up plan, day checklist, questions to ask them) + an 8-question **rapid-fire** round with the same honest scoring.
- **📈 Progress** — Readiness Score (latest score + verdict), trend vs previous sessions, per-criterion averages, and your **recurring weaknesses** counted across all sessions.
- **⚙ Settings** — your **own** free Gemini API key (stored only in `chrome.storage.local`) and a feedback **tone** setting: *Direct* (default) or *Brutal*. Both tell the truth; Brutal only changes wording, never the score.

## How to install (load unpacked)

1. Download / clone this folder to your computer.
2. Open Chrome and go to `chrome://extensions`.
3. Turn on **Developer mode** (top-right toggle).
4. Click **Load unpacked** and select this folder (`intervai-extension`).
5. Pin the IntervAI icon from the extensions menu (puzzle icon) for easy access.

## Get a free Gemini API key

1. Go to [Google AI Studio](https://aistudio.google.com/apikey) and sign in with a Google account.
2. Click **Create API key** and copy it.
3. In the extension, click the **⚙ Settings** button, paste the key, and click **Save key**.

The free tier is enough for personal practice. Never share your key publicly. The key is stored only in your browser and sent only to Google's Gemini API.

## How to use

1. **CV tab first:** drop/paste your CV → **Build my candidate profile**. Everything else gets smarter with a profile saved.
2. **Interview tab:** pick a role → answer each question → read the honest feedback → **retry** the same question and watch your score move.
3. **Bridge tab:** stuck on English? Write the answer in Bangla first, then practise the English version out loud.
4. **Job Match:** paste a circular (or right-click selected job text on any site) → see exactly which requirements you meet, partially meet, or miss.
5. **Day Mode:** interview tomorrow? Build the revision pack and run rapid-fire.
6. **Progress:** check your Readiness Score trend and fix your #1 recurring weakness first.

## Project structure

```
intervai-extension/
├── manifest.json      # Manifest V3 (storage + contextMenus permissions)
├── background.js      # Service worker: right-click "Prepare for this job" menu
├── popup.html         # Popup UI (CV / Interview / Bridge / Job / Day / Progress / Settings)
├── popup.css          # Styles (cream + teal theme)
├── popup.js           # All logic: honest engine, Gemini calls, PDF, storage, flows
├── icons/             # icon16.png, icon48.png, icon128.png
└── lib/               # Bundled pdf.js (pdf.min.js + pdf.worker.min.js, v3.11.174)
```

No build step — plain HTML/CSS/JS. The Gemini model name is a single constant (`GEMINI_MODEL`) at the top of `popup.js`. The honest engine (rubric weights, verdict bands, master prompt) lives at the top of `popup.js` and mirrors the Telegram bot's engine.

## Publishing to the Chrome Web Store (later)

1. Create a [Chrome Web Store developer account](https://chrome.google.com/webstore/devconsole) — one-time **US$5** registration fee.
2. Zip this folder's contents (manifest at the zip root) and upload it in the Developer Dashboard.
3. Fill in the store listing: description, screenshots (1280×800), icon, category, and a **privacy policy URL** (required — state that the API key stays in local storage and CV/answer text goes only to Google's Gemini API).
4. Justify permissions in the review form:
   - `storage` — save API key, tone, CV profile, interview state, progress.
   - `contextMenus` — the right-click "Prepare for this job with IntervAI" item on selected text.
   - host access to `generativelanguage.googleapis.com` — Gemini API calls.
5. Submit for review; approval usually takes a few days.

## Privacy

- Your API key never leaves your browser except in requests to Google's Gemini API.
- CV text, answers and job text are sent only to Google's Gemini API for analysis.
- Your profile, scores and weaknesses are stored locally in your browser (`chrome.storage.local`). "Clear progress data" in the Progress tab wipes score history.
- No analytics, no tracking, no server of ours involved.
