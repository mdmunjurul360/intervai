/*
 * IntervAI — Chrome extension popup logic (Phase 1).
 *
 * What this file does (for learning):
 *  1. Stores the user's own Gemini API key + feedback tone in
 *     chrome.storage.local (never hardcoded).
 *  2. THE HONEST ENGINE (shared with the Telegram bot version):
 *     every answer is scored on a 6-criteria rubric with verdict bands,
 *     using a master prompt that forbids flattery. The weighted overall
 *     score is calculated HERE in code, not by the AI — so scores stay
 *     consistent and honest.
 *  3. CV tab: paste / upload / drag-&-drop a CV → builds a stored
 *     candidate profile (with Bangladesh-specific CV checks) that powers
 *     interview questions and job matching.
 *  4. Mock Interview: 5 questions, honest rubric feedback per answer,
 *     then a retry of the same question ("Answer again").
 *  5. Bridge tab: Bangla/Banglish answer → simple sayable English +
 *     a short Bengali explanation.
 *  6. Job Match: paste a circular → skill-by-skill Meets/Partial/Missing.
 *  7. Day Mode: revision pack + rapid-fire round.
 *  8. Progress: Readiness Score, per-criterion averages, trend, and the
 *     recurring-weakness tracker — all persisted in chrome.storage.local.
 *  9. Right-click "Prepare for this job" (background.js) drops selected
 *     job text into the Job Match tab via "pendingJobText".
 */

/* ============================ CONFIG ============================ */
// Change the model name here if Google releases a newer free flash model.
const GEMINI_MODEL = 'gemini-3.5-flash-lite';
const TOTAL_QUESTIONS = 5;
const RAPID_QUESTIONS = 8;

// pdf.js runs its parser in a "worker" file that we bundle locally in lib/.
if (window.pdfjsLib) {
  pdfjsLib.GlobalWorkerOptions.workerSrc =
    chrome.runtime.getURL('lib/pdf.worker.min.js');
}

/* ====================== THE HONEST ENGINE ====================== */
// The same rubric the Telegram bot uses. Weights must add up to 100.
const RUBRIC = [
  { key: 'relevance', label: 'Relevance', weight: 20 },
  { key: 'structure', label: 'Structure', weight: 15 },
  { key: 'technical', label: 'Technical accuracy', weight: 25 },
  { key: 'evidence', label: 'Examples & evidence', weight: 20 },
  { key: 'clarity', label: 'Clarity', weight: 10 },
  { key: 'language', label: 'Language & delivery', weight: 10 },
];

// Verdict bands: score range -> label + CSS class (see popup.css).
function verdictFor(score) {
  if (score >= 90) return { label: 'Strong', cls: 'band-strong' };
  if (score >= 75) return { label: 'Interview Ready', cls: 'band-ready' };
  if (score >= 60) return { label: 'Developing', cls: 'band-developing' };
  if (score >= 40) return { label: 'Weak', cls: 'band-weak' };
  return { label: 'Not Interview Ready', cls: 'band-notready' };
}

// Weighted overall score, calculated in code from the 6 criterion scores
// (each 0-100). We never let the AI invent the final number.
function weightedOverall(criteria) {
  let total = 0;
  for (const c of RUBRIC) {
    const v = clampScore(criteria && criteria[c.key]);
    total += (v * c.weight) / 100;
  }
  return Math.round(total);
}

function clampScore(v) {
  const n = Number(v);
  if (Number.isNaN(n)) return 0;
  return Math.max(0, Math.min(100, Math.round(n)));
}

// The master honesty rules, prepended to every evaluation prompt.
// This is the heart of IntervAI: "We don't flatter. We evaluate."
function masterRules(tone) {
  const toneLine =
    tone === 'brutal'
      ? 'TONE: Brutal. Be blunt and unsparing in your wording — but judge only the answer, never the person.'
      : 'TONE: Direct. Be factual and plain-spoken — judge only the answer, never the person.';
  return [
    'You are IntervAI, a professional interview evaluator specialising in the Bangladesh job market.',
    '',
    'CORE PRINCIPLE: Never flatter the candidate. Never inflate scores. Never give false encouragement. Never describe a weak answer as good. Your job is not to make candidates feel successful — your job is to help them become successful.',
    '',
    'EVALUATION RULES:',
    '1. Evaluate only what the candidate actually said. Do not assume knowledge they did not show.',
    '2. Do not award points for confidence without evidence. Vague claims ("I am hardworking", "I am passionate") earn almost nothing without a concrete example.',
    '3. Identify unsupported claims, exaggerations, vague statements, irrelevant information and factual mistakes.',
    '4. Separate language problems from knowledge problems — say which one it is.',
    '5. The candidate may be a fresh graduate. Accept academic, personal and project experience as valid evidence; do not demand professional experience.',
    '6. Do not penalise understandable Bangladeshi English merely because it differs from native-speaker English.',
    '7. Never invent achievements, experiences or qualifications when suggesting a better answer. If information is missing, say what the candidate should add from their real experience.',
    '8. Explain exactly why points were deducted.',
    '9. Praise is allowed ONLY if you can quote the exact words that work and say why. Otherwise, no praise.',
    '10. Always end with one specific, small exercise that attacks the weakest area.',
    '',
    toneLine,
  ].join('\n');
}

/* ============================ STORAGE HELPERS ============================ */
// chrome.storage.local is a small key-value store that survives popup closes.
const storageGet = (keys) =>
  new Promise((resolve) => chrome.storage.local.get(keys, resolve));
const storageSet = (obj) =>
  new Promise((resolve) => chrome.storage.local.set(obj, resolve));
const storageRemove = (keys) =>
  new Promise((resolve) => chrome.storage.local.remove(keys, resolve));

async function getApiKey() {
  const { geminiApiKey } = await storageGet(['geminiApiKey']);
  return (geminiApiKey || '').trim();
}

async function getTone() {
  const { tone } = await storageGet(['tone']);
  return tone === 'brutal' ? 'brutal' : 'direct';
}

/* ============================ GEMINI API ============================ */
// One helper for every Gemini call. Throws readable errors the UI can show.
async function callGemini(prompt, maxOutputTokens = 3072) {
  const apiKey = await getApiKey();
  if (!apiKey) {
    throw new Error('No Gemini API key saved. Open Settings (⚙) and paste your key first.');
  }

  const url =
    'https://generativelanguage.googleapis.com/v1beta/models/' +
    GEMINI_MODEL +
    ':generateContent?key=' +
    encodeURIComponent(apiKey);

  let response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.4, maxOutputTokens },
      }),
    });
  } catch (e) {
    throw new Error("Couldn't connect to Google's Gemini API. Check your internet connection and try again.");
  }

  if (!response.ok) {
    let data = null;
    try {
      data = await response.json();
    } catch (e) {
      // Some HTTP errors may not include a JSON response body.
    }
    const googleMessage =
      data && data.error && typeof data.error.message === 'string'
        ? data.error.message
        : response.statusText || 'No additional error details were provided.';
    let friendlyMessage = 'Gemini request failed.';
    if (response.status === 400) {
      friendlyMessage = 'Google rejected the request. Check the request and model settings.';
    } else if (response.status === 401 || response.status === 403) {
      friendlyMessage = 'Google could not authorize this key. Check the key and its Gemini API access in Settings.';
    } else if (response.status === 404) {
      friendlyMessage = 'Google could not find this Gemini model or API endpoint.';
    } else if (response.status === 429) {
      friendlyMessage = "Google's quota or rate limit was reached. Wait and try again, or check your quota.";
    } else if (response.status >= 500) {
      friendlyMessage = "Google's Gemini service is temporarily unavailable. Try again shortly.";
    }
    throw new Error(
      friendlyMessage + ' Google returned HTTP ' + response.status + ': ' + googleMessage
    );
  }

  let data;
  try {
    data = await response.json();
  } catch (e) {
    throw new Error('Gemini returned an unreadable response (HTTP ' + response.status + '). Please try again.');
  }
  const text =
    data &&
    data.candidates &&
    data.candidates[0] &&
    data.candidates[0].content &&
    data.candidates[0].content.parts &&
    data.candidates[0].content.parts.map((p) => p.text || '').join('');

  if (!text) throw new Error('Gemini returned an empty response. Please try again.');
  return text.trim();
}

// Ask Gemini for JSON and parse it defensively (models sometimes wrap JSON
// in ``` fences or add a sentence around it).
async function callGeminiJson(prompt) {
  const raw = await callGemini(prompt + '\n\nReply with ONLY valid JSON. No markdown fences, no extra text.');
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) {
    throw new Error('The AI reply was not in the expected format. Please try again.');
  }
  try {
    return JSON.parse(raw.slice(start, end + 1));
  } catch (e) {
    throw new Error('The AI reply could not be read. Please try again.');
  }
}

/* ============================ UI HELPERS ============================ */
const $ = (id) => document.getElementById(id);

function setStatus(id, message, ok) {
  const el = $(id);
  el.textContent = message || '';
  el.classList.toggle('ok', !!ok);
}

function escapeHtml(text) {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Very small "markdown-ish" formatter: **bold**, ## headings, - bullets, line breaks.
// (Not a full markdown parser — just enough for Gemini's replies.)
function formatAiText(text) {
  const esc = escapeHtml(text);
  const lines = esc.split('\n');
  let html = '';
  let inList = false;
  for (const raw of lines) {
    const line = raw.trim();
    const bolded = line.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
    if (/^#{1,3}\s/.test(line)) {
      if (inList) { html += '</ul>'; inList = false; }
      html += '<h4>' + bolded.replace(/^#{1,3}\s/, '') + '</h4>';
    } else if (/^[-*•]\s/.test(line)) {
      if (!inList) { html += '<ul>'; inList = true; }
      html += '<li>' + bolded.replace(/^[-*•]\s/, '') + '</li>';
    } else if (line === '') {
      if (inList) { html += '</ul>'; inList = false; }
    } else {
      if (inList) { html += '</ul>'; inList = false; }
      html += '<p>' + bolded + '</p>';
    }
  }
  if (inList) html += '</ul>';
  return html;
}

// Render the honest score card: overall + verdict + 6 criterion bars.
// previousScore (optional) shows the retry delta, e.g. "+14 vs last attempt".
function scoreCardHtml(criteria, overall, previousScore) {
  const verdict = verdictFor(overall);
  let delta = '';
  if (typeof previousScore === 'number') {
    const d = overall - previousScore;
    if (d > 0) delta = '<span class="score-delta up">+' + d + ' vs last attempt</span>';
    else if (d < 0) delta = '<span class="score-delta down">' + d + ' vs last attempt</span>';
    else delta = '<span class="score-delta">same as last attempt</span>';
  }
  let bars = '';
  for (const c of RUBRIC) {
    const v = clampScore(criteria && criteria[c.key]);
    const cls = v < 40 ? 'crit-fill bad' : v < 60 ? 'crit-fill low' : 'crit-fill';
    bars +=
      '<div class="crit-row"><span class="crit-name">' + c.label + ' (' + c.weight + '%)</span>' +
      '<span class="crit-bar"><span class="' + cls + '" style="width:' + v + '%"></span></span>' +
      '<span class="crit-val">' + v + '</span></div>';
  }
  return (
    '<div class="score-card"><div class="score-head">' +
    '<span class="score-num">' + overall + '<small>/100</small></span>' +
    '<span class="score-verdict ' + verdict.cls + '">' + verdict.label + '</span>' + delta +
    '</div>' + bars + '</div>'
  );
}

/* ============================ TABS & VIEWS ============================ */
const VIEWS = ['view-settings', 'view-cv', 'view-interview', 'view-bridge', 'view-job', 'view-day', 'view-progress'];

function showView(viewId) {
  VIEWS.forEach((id) => $(id).classList.toggle('hidden', id !== viewId));
}

function activateTab(tabName) {
  document.querySelectorAll('.tab').forEach((t) =>
    t.classList.toggle('active', t.dataset.tab === tabName)
  );
  showView('view-' + tabName);
  if (tabName === 'progress') renderProgress();
}

document.querySelectorAll('.tab').forEach((tab) => {
  tab.addEventListener('click', () => activateTab(tab.dataset.tab));
});

$('btn-settings').addEventListener('click', () => showView('view-settings'));
$('btn-back').addEventListener('click', () => activateTab('cv'));

/* ============================ SETTINGS ============================ */
$('btn-save-key').addEventListener('click', async () => {
  const key = $('api-key').value.trim();
  if (!key) {
    setStatus('key-status', 'Paste a key first — the field is empty.');
    return;
  }
  const btn = $('btn-save-key');
  btn.disabled = true;
  setStatus('key-status', 'Saving and testing your key…');
  try {
    await storageSet({ geminiApiKey: key });
    await callGemini('Reply with only OK.', 8);
    setStatus('key-status', '✅ Key works. It is saved in this browser.', true);
  } catch (e) {
    setStatus('key-status', e.message);
  } finally {
    btn.disabled = false;
  }
});

$('btn-save-tone').addEventListener('click', async () => {
  await storageSet({ tone: $('tone-select').value });
  setStatus('tone-status', 'Tone saved. Scores stay the same — only the wording changes.', true);
});

/* ============================ CV PROFILING ============================ */
// Read a .txt file as plain text.
function readTxtFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Could not read that file.'));
    reader.readAsText(file);
  });
}

// Extract text from a PDF using the bundled pdf.js (runs fully on-device).
async function readPdfFile(file) {
  if (!window.pdfjsLib) throw new Error('PDF library failed to load. Paste the CV text instead.');
  const buffer = await file.arrayBuffer();
  const pdf = await pdfjsLib.getDocument({ data: buffer }).promise;
  let text = '';
  for (let pageNo = 1; pageNo <= pdf.numPages; pageNo++) {
    const page = await pdf.getPage(pageNo);
    const content = await page.getTextContent();
    text += content.items.map((item) => item.str).join(' ') + '\n';
  }
  return text.trim();
}

// Shared by the file picker AND drag-&-drop: load a file into the CV box.
async function loadCvFile(file) {
  setStatus('cv-status', 'Reading file…');
  try {
    let text;
    if (file.name.toLowerCase().endsWith('.pdf')) {
      text = await readPdfFile(file);
      if (!text) throw new Error('No text found in this PDF (it may be a scanned image). Paste the CV text instead.');
    } else if (file.name.toLowerCase().endsWith('.txt')) {
      text = await readTxtFile(file);
    } else {
      throw new Error('Only .pdf and .txt files are supported. Paste the CV text instead.');
    }
    $('cv-text').value = text;
    setStatus('cv-status', 'File loaded. Now click "Build my candidate profile".', true);
  } catch (e) {
    setStatus('cv-status', e.message);
  }
}

$('cv-file').addEventListener('change', (event) => {
  const file = event.target.files[0];
  if (file) loadCvFile(file);
});

// Drag & drop onto the dropzone (and stop the browser navigating away if
// the user misses the zone).
const dropzone = $('cv-dropzone');
['dragenter', 'dragover'].forEach((evt) =>
  dropzone.addEventListener(evt, (e) => {
    e.preventDefault();
    dropzone.classList.add('drag-over');
  })
);
['dragleave', 'drop'].forEach((evt) =>
  dropzone.addEventListener(evt, (e) => {
    e.preventDefault();
    dropzone.classList.remove('drag-over');
  })
);
dropzone.addEventListener('drop', (e) => {
  const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
  if (file) loadCvFile(file);
  else setStatus('cv-status', 'Drop a .pdf or .txt file, please.');
});
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => e.preventDefault());

// Build the candidate profile. This is the on-ramp: the profile powers
// CV-based interview questions and job matching (per the product plan,
// CV scanning alone is not the product — the profile is).
$('btn-analyze').addEventListener('click', async () => {
  const cvText = $('cv-text').value.trim();
  if (cvText.length < 80) {
    setStatus('cv-status', 'Please paste more CV text (at least a few lines) or drop a file.');
    return;
  }
  const btn = $('btn-analyze');
  btn.disabled = true;
  setStatus('cv-status', 'Building your profile with Gemini… this can take a few seconds.');

  const tone = await getTone();
  const prompt =
    masterRules(tone) + '\n\n' +
    'TASK: Analyse the CV below and build a candidate profile. Be honest — flag vague or unsupported claims instead of repeating them.\n\n' +
    'Also run these BANGLADESH-SPECIFIC CV checks and report each one:\n' +
    '- Photo: does the CV mention/include a photo? (Common in BD CVs; note it either way.)\n' +
    '- NID / personal details: is an NID number or excessive personal data present? (Advise removing NID from CVs sent to unknown employers.)\n' +
    '- "Father\'s Name" / "Mother\'s Name" / religion / marital status sections: present? (Old-style BD sections — advise whether to keep or drop for private-sector IT jobs.)\n' +
    '- Length: estimate from the text whether this looks like a 1-page or 2+ page CV; fresh graduates should aim for 1 page.\n' +
    '- Objective/Summary: present and specific, or generic filler?\n' +
    '- References: present? ("Available on request" is wasted space.)\n' +
    '- Contact details: professional email and phone present?\n\n' +
    'Return JSON with exactly this shape:\n' +
    '{\n' +
    '  "profile": {\n' +
    '    "targetRole": "best-fit role in a few words",\n' +
    '    "summary": "2-3 honest sentences about this candidate",\n' +
    '    "skills": ["skill1", "skill2"],\n' +
    '    "projects": [{"name": "project name", "what": "one line: what it does + tech used"}],\n' +
    '    "experience": "one line: experience level (e.g. fresh graduate, internships, freelance)"\n' +
    '  },\n' +
    '  "strengths": ["..."],\n' +
    '  "gaps": ["..."],\n' +
    '  "bdChecks": [{"item": "Photo", "status": "ok|warning|missing", "note": "short note"}],\n' +
    '  "tips": ["practical improvement tip", "..."],\n' +
    '  "questions": ["8-10 interview questions an interviewer would ask THIS candidate, referencing their actual projects/skills"]\n' +
    '}\n\n' +
    'CV TEXT:\n"""\n' + cvText.slice(0, 15000) + '\n"""';

  try {
    const data = await callGeminiJson(prompt);
    // Save the profile so Interview + Job Match can use it.
    await storageSet({
      candidateProfile: {
        profile: data.profile || {},
        strengths: data.strengths || [],
        gaps: data.gaps || [],
        questions: data.questions || [],
        cvText: cvText.slice(0, 15000),
        updatedAt: Date.now(),
      },
    });
    $('cv-result').innerHTML = renderProfile(data);
    $('cv-result').classList.remove('hidden');
    $('profile-note').classList.remove('hidden');
    setStatus('cv-status', 'Profile built and saved.', true);
  } catch (e) {
    setStatus('cv-status', e.message);
  } finally {
    btn.disabled = false;
  }
});

function renderProfile(data) {
  const p = data.profile || {};
  let html = '<h3>👤 Candidate profile</h3>';
  html += '<p><strong>Best-fit role:</strong> ' + escapeHtml(p.targetRole || '—') + '</p>';
  html += '<p>' + escapeHtml(p.summary || '') + '</p>';
  if (p.experience) html += '<p><strong>Experience:</strong> ' + escapeHtml(p.experience) + '</p>';
  if (Array.isArray(p.skills) && p.skills.length) {
    html += '<h4>Skills found</h4><p>' + p.skills.map(escapeHtml).join(' · ') + '</p>';
  }
  if (Array.isArray(p.projects) && p.projects.length) {
    html += '<h4>Projects found</h4><ul>' +
      p.projects.map((pr) => '<li><strong>' + escapeHtml(pr.name) + '</strong> — ' + escapeHtml(pr.what) + '</li>').join('') +
      '</ul>';
  }
  const list = (title, arr) =>
    Array.isArray(arr) && arr.length
      ? '<h4>' + title + '</h4><ul>' + arr.map((x) => '<li>' + escapeHtml(x) + '</li>').join('') + '</ul>'
      : '';
  html += list('💪 Strengths', data.strengths);
  html += list('⚠️ Gaps & weaknesses', data.gaps);
  if (Array.isArray(data.bdChecks) && data.bdChecks.length) {
    html += '<h4>🇧🇩 Bangladesh CV checks</h4>';
    for (const c of data.bdChecks) {
      const st = ['ok', 'warning', 'missing'].includes(c.status) ? c.status : 'warning';
      html += '<div class="skill-row"><span class="badge ' + st + '">' + st.toUpperCase() + '</span>' +
        '<span><strong>' + escapeHtml(c.item) + '</strong> — ' + escapeHtml(c.note) + '</span></div>';
    }
  }
  html += list('🎯 Improvement tips', data.tips);
  if (Array.isArray(data.questions) && data.questions.length) {
    html += '<h4>❓ Likely interview questions for you</h4><ol>' +
      data.questions.map((q) => '<li>' + escapeHtml(q) + '</li>').join('') + '</ol>';
  }
  return html;
}

/* ============================ BANGLA-TO-ENGLISH BRIDGE ============================ */
// The user explains in Bangla/Banglish; we build a simple, natural English
// answer they can actually SAY — without inventing experience they don't have.
$('btn-bridge').addEventListener('click', async () => {
  const input = $('bridge-input').value.trim();
  if (input.length < 10) {
    setStatus('bridge-status', 'Write your answer in Bangla or Banglish first (a sentence or two).');
    return;
  }
  const btn = $('btn-bridge');
  btn.disabled = true;
  setStatus('bridge-status', 'Building your English version…');

  const tone = await getTone();
  const prompt =
    masterRules(tone) + '\n\n' +
    'TASK: The candidate below explained an interview answer in Bangla or Banglish (mixed Bangla-English). ' +
    'Turn it into SIMPLE, natural spoken English they could actually say in an interview. Rules:\n' +
    '- Keep their real meaning and real experience. Never add achievements they did not mention.\n' +
    '- Use short, easy sentences (fresh-graduate level English, not fancy corporate English).\n' +
    '- If their Bangla answer is vague or empty, say so honestly in the explanation and tell them what concrete detail to add.\n' +
    '- Explain in Bengali (Bangla script) what you changed and why, briefly.\n\n' +
    'Return JSON: {"english": "the sayable English answer", "explanation_bn": "short Bengali explanation", "add_this": "one concrete detail the candidate should add from their real experience, or empty string"}\n\n' +
    'CANDIDATE ANSWER (Bangla/Banglish):\n"""\n' + input.slice(0, 4000) + '\n"""';

  try {
    const data = await callGeminiJson(prompt);
    let html = '<h3>🗣️ Say it like this</h3>';
    html += '<div class="sayable" id="bridge-english">' + escapeHtml(data.english || '') + '</div>';
    html += '<div class="copy-row"><button class="btn ghost" id="btn-copy-bridge">Copy English</button></div>';
    if (data.explanation_bn) html += '<h4>ব্যাখ্যা</h4><p>' + escapeHtml(data.explanation_bn) + '</p>';
    if (data.add_this) html += '<h4>➕ Add this from your real experience</h4><p>' + escapeHtml(data.add_this) + '</p>';
    $('bridge-result').innerHTML = html;
    $('bridge-result').classList.remove('hidden');
    $('btn-copy-bridge').addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(data.english || '');
        setStatus('bridge-status', 'Copied. Now practise saying it out loud.', true);
      } catch (e) {
        setStatus('bridge-status', 'Copy failed — select the text manually.');
      }
    });
    setStatus('bridge-status', 'Done. Practise it out loud 3 times.', true);
  } catch (e) {
    setStatus('bridge-status', e.message);
  } finally {
    btn.disabled = false;
  }
});

/* ============================ JOB MATCH ============================ */
// Skill-by-skill Meets/Partial/Missing — NOT just a percentage.
$('btn-job-match').addEventListener('click', async () => {
  const jobText = $('job-text').value.trim();
  if (jobText.length < 60) {
    setStatus('job-status', 'Paste the job circular first (at least a few lines).');
    return;
  }
  const { candidateProfile } = await storageGet(['candidateProfile']);
  if (!candidateProfile) {
    setStatus('job-status', 'No CV profile saved yet. Build one in the CV tab first, then come back.');
    return;
  }
  const btn = $('btn-job-match');
  btn.disabled = true;
  setStatus('job-status', 'Matching your profile against this job…');

  const tone = await getTone();
  const prompt =
    masterRules(tone) + '\n\n' +
    'TASK: Compare the candidate profile below against the job circular. For EVERY requirement in the circular, judge honestly:\n' +
    '- "Meets" = clear evidence in the profile.\n' +
    '- "Partial" = some related evidence but not the full requirement.\n' +
    '- "Missing" = no evidence. Do not guess or be generous.\n' +
    'Also separate what the candidate can realistically improve before applying/interviewing from what takes months.\n\n' +
    'Return JSON:\n' +
    '{"verdict": "one honest sentence: should they apply now, apply after quick fixes, or not yet — and why",\n' +
    ' "skills": [{"skill": "requirement name", "level": "Meets|Partial|Missing", "note": "evidence or what is lacking, one line"}],\n' +
    ' "quickWins": ["things fixable in days"],\n' +
    ' "longerTerm": ["things needing weeks/months"],\n' +
    ' "likelyQuestions": ["5 interview questions this employer would likely ask this candidate"]}\n\n' +
    'CANDIDATE PROFILE (JSON):\n' + JSON.stringify(candidateProfile.profile || {}) + '\n\n' +
    'CANDIDATE CV TEXT:\n"""\n' + (candidateProfile.cvText || '').slice(0, 8000) + '\n"""\n\n' +
    'JOB CIRCULAR:\n"""\n' + jobText.slice(0, 8000) + '\n"""';

  try {
    const data = await callGeminiJson(prompt);
    let html = '<h3>🎯 Match verdict</h3><p>' + escapeHtml(data.verdict || '') + '</p>';
    if (Array.isArray(data.skills)) {
      html += '<h4>Skill by skill</h4>';
      for (const s of data.skills) {
        const lvl = ['Meets', 'Partial', 'Missing'].includes(s.level) ? s.level : 'Partial';
        html += '<div class="skill-row"><span class="badge ' + lvl.toLowerCase() + '">' + lvl + '</span>' +
          '<span><strong>' + escapeHtml(s.skill) + '</strong> — ' + escapeHtml(s.note) + '</span></div>';
      }
    }
    const list = (title, arr) =>
      Array.isArray(arr) && arr.length
        ? '<h4>' + title + '</h4><ul>' + arr.map((x) => '<li>' + escapeHtml(x) + '</li>').join('') + '</ul>'
        : '';
    html += list('⚡ Quick wins (days)', data.quickWins);
    html += list('🗓️ Longer term (weeks/months)', data.longerTerm);
    if (Array.isArray(data.likelyQuestions) && data.likelyQuestions.length) {
      html += '<h4>❓ Likely questions from this employer</h4><ol>' +
        data.likelyQuestions.map((q) => '<li>' + escapeHtml(q) + '</li>').join('') + '</ol>';
    }
    $('job-result').innerHTML = html;
    $('job-result').classList.remove('hidden');
    setStatus('job-status', 'Done.', true);
  } catch (e) {
    setStatus('job-status', e.message);
  } finally {
    btn.disabled = false;
  }
});

/* ============================ THE EVALUATOR ============================ */
// Score ONE answer with the honest engine. Returns:
// { criteria:{relevance,structure,technical,evidence,clarity,language},
//   overall, verdict, wentWrong, recruiterView, improve, exercise, weaknesses[] }
// The overall is computed in code (weightedOverall) — never trusted from the AI.
async function evaluateAnswer(role, question, answer) {
  const tone = await getTone();
  const prompt =
    masterRules(tone) + '\n\n' +
    'TASK: Evaluate the candidate answer below for the role of "' + role + '".\n' +
    'Score each criterion 0-100:\n' +
    '- relevance: does it actually answer the question asked?\n' +
    '- structure: is it organised (e.g. situation → action → result), or rambling?\n' +
    '- technical: is the content correct for this role? (For non-technical questions, judge role-relevant knowledge/reasoning.)\n' +
    '- evidence: concrete examples, numbers, real project details — or empty claims?\n' +
    '- clarity: easy to follow?\n' +
    '- language: English quality and delivery as written. Do NOT punish understandable Bangladeshi English; punish only what hurts understanding.\n\n' +
    'Return JSON:\n' +
    '{"criteria": {"relevance": 0, "structure": 0, "technical": 0, "evidence": 0, "clarity": 0, "language": 0},\n' +
    ' "wentWrong": "what failed, specifically. Quote the weak words if useful.",\n' +
    ' "recruiterView": "what a recruiter would think hearing this, in one or two sentences",\n' +
    ' "improve": "how to fix it — concrete, using only experience the candidate actually has",\n' +
    ' "exercise": "one small practice exercise for the weakest area",\n' +
    ' "weaknesses": ["short tags like: no specific example, vague claims, off-topic, weak structure, missing technical depth, poor English clarity"]}\n\n' +
    'QUESTION: ' + question + '\n' +
    'CANDIDATE ANSWER: ' + answer;

  const data = await callGeminiJson(prompt);
  const criteria = {};
  for (const c of RUBRIC) criteria[c.key] = clampScore(data.criteria && data.criteria[c.key]);
  return {
    criteria,
    overall: weightedOverall(criteria),
    wentWrong: data.wentWrong || '',
    recruiterView: data.recruiterView || '',
    improve: data.improve || '',
    exercise: data.exercise || '',
    weaknesses: Array.isArray(data.weaknesses) ? data.weaknesses.slice(0, 4) : [],
  };
}

// Fixed feedback format (same as the bot): score → verdict → what went
// wrong → recruiter view → how to improve → exercise → retry challenge.
function feedbackHtml(ev, previousScore, isRetry) {
  let html = scoreCardHtml(ev.criteria, ev.overall, previousScore);
  html += '<p><strong>❌ What went wrong:</strong> ' + escapeHtml(ev.wentWrong) + '</p>';
  html += '<p><strong>🧑‍💼 What a recruiter thinks:</strong> ' + escapeHtml(ev.recruiterView) + '</p>';
  html += '<p><strong>🛠️ How to improve:</strong> ' + escapeHtml(ev.improve) + '</p>';
  if (ev.exercise) html += '<p><strong>🏋️ Exercise:</strong> ' + escapeHtml(ev.exercise) + '</p>';
  if (!isRetry) {
    html += '<p><strong>🔁 Retry challenge:</strong> Answer the same question again now, fixing the biggest problem above. Your score change will be shown.</p>';
  }
  return html;
}

/* ============================ READINESS & WEAKNESS TRACKER ============================ */
// Every scored answer (interview + rapid-fire) is recorded so the Progress
// tab can show the Readiness Score, trend, and recurring weaknesses.
// Storage shape: { history: [{date, role, overall, criteria, weaknesses[]}] }
async function recordScore(role, ev) {
  const { readiness } = await storageGet(['readiness']);
  const data = readiness && Array.isArray(readiness.history) ? readiness : { history: [] };
  data.history.push({
    date: Date.now(),
    role,
    overall: ev.overall,
    criteria: ev.criteria,
    weaknesses: ev.weaknesses || [],
  });
  if (data.history.length > 200) data.history = data.history.slice(-200);
  await storageSet({ readiness: data });
}

async function renderProgress() {
  const { readiness } = await storageGet(['readiness']);
  const history = readiness && Array.isArray(readiness.history) ? readiness.history : [];
  const body = $('progress-body');
  if (!history.length) {
    body.innerHTML = '<p class="hint">No scored answers yet. Finish a mock interview or rapid-fire round and your Readiness Score will appear here.</p>';
    return;
  }

  const latest = history[history.length - 1];
  const verdict = verdictFor(latest.overall);

  // Trend: compare average of last 3 answers vs the 3 before them.
  const avg = (arr) => Math.round(arr.reduce((s, x) => s + x, 0) / arr.length);
  let trendHtml = '<span class="trend">Not enough data for a trend yet — keep practising.</span>';
  if (history.length >= 4) {
    const last3 = avg(history.slice(-3).map((h) => h.overall));
    const prev3 = avg(history.slice(-6, -3).map((h) => h.overall));
    const d = last3 - prev3;
    trendHtml = d > 0
      ? '<span class="trend" style="color:#15803d">▲ +' + d + ' vs your previous sessions — improving</span>'
      : d < 0
        ? '<span class="trend" style="color:#b91c1c">▼ ' + d + ' vs your previous sessions — slipping</span>'
        : '<span class="trend">— flat vs your previous sessions</span>';
  }

  // Per-criterion averages across all scored answers.
  const critAvg = {};
  for (const c of RUBRIC) {
    critAvg[c.key] = avg(history.map((h) => (h.criteria && h.criteria[c.key]) || 0));
  }

  // Recurring weaknesses: count tags across history, show the top ones.
  const counts = {};
  for (const h of history) {
    for (const w of h.weaknesses || []) {
      const tag = String(w).toLowerCase().trim();
      if (tag) counts[tag] = (counts[tag] || 0) + 1;
    }
  }
  const topWeak = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 5);

  let html = '<div class="score-card"><div class="score-head">' +
    '<span class="readiness-num">' + latest.overall + '</span>' +
    '<span><span class="score-verdict ' + verdict.cls + '">' + verdict.label + '</span><br>' + trendHtml + '</span></div>';
  html += '<p class="hint">Readiness Score = your latest answer score. ' + history.length + ' answer(s) scored so far. Hireable for most junior roles ≈ 75+.</p>';
  for (const c of RUBRIC) {
    const v = critAvg[c.key];
    const cls = v < 40 ? 'crit-fill bad' : v < 60 ? 'crit-fill low' : 'crit-fill';
    html += '<div class="crit-row"><span class="crit-name">' + c.label + '</span>' +
      '<span class="crit-bar"><span class="' + cls + '" style="width:' + v + '%"></span></span>' +
      '<span class="crit-val">' + v + '</span></div>';
  }
  html += '</div>';
  if (topWeak.length) {
    html += '<h4>🔁 Your recurring weaknesses</h4><p>' +
      topWeak.map(([tag, n]) => '<span class="weak-chip">' + escapeHtml(tag) + ' ×' + n + '</span>').join('') +
      '</p><p class="hint">These keep coming back. Fix the top one first — that is your biggest score jump.</p>';
  }
  body.innerHTML = html;
}

$('btn-clear-progress').addEventListener('click', async () => {
  await storageRemove(['readiness']);
  renderProgress();
  setStatus('progress-status', 'Progress data cleared.', true);
});

/* ============================ MOCK INTERVIEW ============================ */
// State shape saved in chrome.storage.local under "interviewState":
// { role, questionIndex, currentQuestion, awaitingRetry,
//   history: [{q, a, ev, retryA, retryEv}], finished, summary }
let interview = null;

function addBubble(kind, text) {
  const div = document.createElement('div');
  div.className = 'bubble ' + kind;
  div.textContent = text;
  $('chat-messages').appendChild(div);
  $('chat-messages').scrollTop = $('chat-messages').scrollHeight;
}

function addFeedbackBubble(html) {
  const div = document.createElement('div');
  div.className = 'bubble feedback';
  div.innerHTML = html;
  $('chat-messages').appendChild(div);
  $('chat-messages').scrollTop = $('chat-messages').scrollHeight;
}

function renderInterview() {
  if (!interview) {
    $('interview-setup').classList.remove('hidden');
    $('interview-chat').classList.add('hidden');
    return;
  }
  $('interview-setup').classList.add('hidden');
  $('interview-chat').classList.remove('hidden');
  $('chat-role').textContent = 'Role: ' + interview.role;
  $('chat-progress').textContent = interview.finished
    ? 'Interview complete'
    : 'Question ' + (interview.questionIndex + 1) + ' of ' + TOTAL_QUESTIONS +
      (interview.awaitingRetry ? ' · retry' : '');

  $('chat-messages').innerHTML = '';
  interview.history.forEach((turn) => {
    addBubble('ai', turn.q);
    addBubble('user', turn.a);
    addFeedbackBubble(feedbackHtml(turn.ev, undefined, !!turn.retryEv));
    if (turn.retryEv) {
      addBubble('user', turn.retryA);
      addFeedbackBubble(feedbackHtml(turn.retryEv, turn.ev.overall, true));
    }
  });
  if (!interview.finished && interview.currentQuestion && !interview.awaitingRetry) {
    addBubble('ai', interview.currentQuestion);
  }
  if (interview.finished && interview.summary) {
    addFeedbackBubble(formatAiText(interview.summary));
  }
  $('chat-answer').disabled = interview.finished;
  $('btn-send-answer').disabled = interview.finished;
  $('btn-send-answer').textContent = interview.awaitingRetry ? 'Send retry' : 'Send answer';
}

async function saveInterview() {
  if (interview) await storageSet({ interviewState: interview });
  else await storageRemove(['interviewState']);
}

// Questions come from the saved CV profile when available (questions about
// the candidate's OWN projects), otherwise generic role questions.
async function askNextQuestion() {
  const asked = interview.history.map((t) => t.q).join('\n- ');
  let profileNote = '';
  if (interview.useProfile) {
    const { candidateProfile } = await storageGet(['candidateProfile']);
    if (candidateProfile && candidateProfile.profile) {
      profileNote =
        'The candidate profile is: ' + JSON.stringify(candidateProfile.profile) +
        '\nPrefer questions that probe THIS candidate\'s actual projects, skills and claims (ask them to explain and defend their own work). Mix in role fundamentals too.\n';
    }
  }
  const prompt =
    'You are a professional interviewer conducting a mock interview for the role of "' +
    interview.role + '". Ask ONE interview question (question ' +
    (interview.questionIndex + 1) + ' of ' + TOTAL_QUESTIONS + '). ' +
    'Mix technical and behavioural questions suitable for this role. ' +
    profileNote +
    (asked ? 'Do not repeat these already-asked questions:\n- ' + asked + '\n' : '') +
    'Reply with ONLY the question text, nothing else.';
  interview.currentQuestion = await callGemini(prompt);
}

$('role-select').addEventListener('change', () => {
  $('role-custom').classList.toggle('hidden', $('role-select').value !== 'custom');
});

$('btn-start-interview').addEventListener('click', async () => {
  let role = $('role-select').value;
  if (role === 'custom') {
    role = $('role-custom').value.trim();
    if (!role) {
      setStatus('interview-status', 'Type your custom role first.');
      return;
    }
  }
  const btn = $('btn-start-interview');
  btn.disabled = true;
  setStatus('interview-status', 'Preparing your first question…');
  try {
    interview = {
      role,
      useProfile: $('use-profile').checked,
      questionIndex: 0,
      currentQuestion: '',
      awaitingRetry: false,
      history: [],
      finished: false,
      summary: '',
    };
    await askNextQuestion();
    await saveInterview();
    renderInterview();
    setStatus('interview-status', '');
  } catch (e) {
    interview = null;
    setStatus('interview-status', e.message);
  } finally {
    btn.disabled = false;
  }
});

$('btn-send-answer').addEventListener('click', async () => {
  const answer = $('chat-answer').value.trim();
  if (!answer || !interview || interview.finished) return;

  const btn = $('btn-send-answer');
  btn.disabled = true;
  setStatus('chat-status', 'Evaluating honestly… no flattery, just facts.');

  try {
    if (!interview.awaitingRetry) {
      // First attempt at this question → score it, then demand a retry.
      const ev = await evaluateAnswer(interview.role, interview.currentQuestion, answer);
      await recordScore(interview.role, ev);
      interview.history.push({ q: interview.currentQuestion, a: answer, ev });
      interview.awaitingRetry = true;
      $('chat-answer').value = '';
      await saveInterview();
      renderInterview();
      setStatus('chat-status', 'Now retry the same question, fixing the biggest problem.', true);
    } else {
      // Retry attempt → score again, show the delta, then move on.
      const turn = interview.history[interview.history.length - 1];
      const ev = await evaluateAnswer(interview.role, turn.q, answer);
      await recordScore(interview.role, ev);
      turn.retryA = answer;
      turn.retryEv = ev;
      interview.awaitingRetry = false;
      $('chat-answer').value = '';

      if (interview.history.length >= TOTAL_QUESTIONS) {
        const tone = await getTone();
        const scores = interview.history.map((t) => (t.retryEv || t.ev).overall);
        const avgScore = Math.round(scores.reduce((s, x) => s + x, 0) / scores.length);
        const transcript = interview.history
          .map((t, i) => 'Q' + (i + 1) + ': ' + t.q + '\nFinal answer: ' + (t.retryA || t.a) + '\nScore: ' + (t.retryEv || t.ev).overall + '/100')
          .join('\n\n');
        interview.summary = await callGemini(
          masterRules(tone) + '\n\n' +
          'TASK: Write the final summary of this mock interview for "' + interview.role + '". Average score: ' + avgScore + '/100.\n' +
          'Use exactly these sections:\n## Overall verdict\n## Strongest points (only with evidence from the transcript)\n## Top 3 things to fix (most damaging first)\n## Your next 7 days of practice (concrete daily actions)\n\n' +
          transcript
        );
        interview.finished = true;
        interview.currentQuestion = '';
      } else {
        interview.questionIndex += 1;
        await askNextQuestion();
      }
      await saveInterview();
      renderInterview();
      setStatus('chat-status', '');
    }
  } catch (e) {
    setStatus('chat-status', e.message);
  } finally {
    btn.disabled = false;
  }
});

$('btn-end-interview').addEventListener('click', async () => {
  interview = null;
  await saveInterview();
  renderInterview();
  setStatus('interview-status', 'Interview cleared. Your scores stay in the Progress tab.', true);
});

/* ============================ INTERVIEW DAY MODE ============================ */
// A last-minute revision pack (role + date + saved profile + known
// weaknesses) plus a rapid-fire round of short questions.
$('btn-day-pack').addEventListener('click', async () => {
  const role = $('day-role').value.trim() || 'the role you applied for';
  const date = $('day-date').value;
  const btn = $('btn-day-pack');
  btn.disabled = true;
  setStatus('day-status', 'Building your revision pack…');

  try {
    const tone = await getTone();
    const { candidateProfile, readiness } = await storageGet(['candidateProfile', 'readiness']);
    const weakTags = {};
    for (const h of (readiness && readiness.history) || []) {
      for (const w of h.weaknesses || []) weakTags[w] = (weakTags[w] || 0) + 1;
    }
    const topWeak = Object.entries(weakTags).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([t]) => t);

    const prompt =
      masterRules(tone) + '\n\n' +
      'TASK: Build a last-minute Interview Day revision pack.\n' +
      'Role/company: ' + role + '\n' +
      (date ? 'Interview date: ' + date + '\n' : '') +
      (candidateProfile && candidateProfile.profile
        ? 'Candidate profile: ' + JSON.stringify(candidateProfile.profile) + '\n'
        : 'No CV profile saved — keep advice general but concrete.\n') +
      (topWeak.length ? 'Known recurring weaknesses to patch: ' + topWeak.join(', ') + '\n' : '') +
      '\nUse exactly these sections:\n' +
      '## Revise these topics (in priority order)\n' +
      '## Your 60-second "Tell me about yourself" (draft from the profile only — no invented facts)\n' +
      '## 10-minute warm-up plan\n' +
      '## Day checklist (documents, dress, arrival, what to carry)\n' +
      '## Questions YOU should ask them\n' +
      'Keep it practical and honest. No motivational fluff.';

    const pack = await callGemini(prompt);
    $('day-result').innerHTML = formatAiText(pack);
    $('day-result').classList.remove('hidden');
    $('rapidfire').classList.remove('hidden');
    setStatus('day-status', 'Pack ready. Now do the rapid-fire round below.', true);
  } catch (e) {
    setStatus('day-status', e.message);
  } finally {
    btn.disabled = false;
  }
});

// Rapid-fire state: { role, questions[], index, scores[] }
let rapid = null;

$('btn-rapid-start').addEventListener('click', async () => {
  const role = $('day-role').value.trim() || 'Software Engineer';
  const btn = $('btn-rapid-start');
  btn.disabled = true;
  setStatus('rapid-status', 'Preparing rapid-fire questions…');
  try {
    const { candidateProfile } = await storageGet(['candidateProfile']);
    const profileNote =
      candidateProfile && candidateProfile.profile
        ? 'Candidate profile: ' + JSON.stringify(candidateProfile.profile) + '\nInclude at least 3 questions about their own projects/skills.\n'
        : '';
    const data = await callGeminiJson(
      'You are an interviewer for "' + role + '". ' + profileNote +
      'Return JSON: {"questions": ["' + RAPID_QUESTIONS + ' short interview questions, each answerable in 2-3 sentences, mixed technical and behavioural"]}'
    );
    const questions = (data.questions || []).slice(0, RAPID_QUESTIONS);
    if (!questions.length) throw new Error('No questions returned. Try again.');
    rapid = { role, questions, index: 0, scores: [] };
    $('rapid-area').classList.remove('hidden');
    $('rapid-feedback').classList.add('hidden');
    $('rapid-question').textContent = 'Q1/' + questions.length + ': ' + questions[0];
    $('rapid-answer').value = '';
    setStatus('rapid-status', '');
  } catch (e) {
    setStatus('rapid-status', e.message);
  } finally {
    btn.disabled = false;
  }
});

$('btn-rapid-send').addEventListener('click', async () => {
  if (!rapid) return;
  const answer = $('rapid-answer').value.trim();
  if (!answer) {
    setStatus('rapid-status', 'Type a short answer first.');
    return;
  }
  const btn = $('btn-rapid-send');
  btn.disabled = true;
  setStatus('rapid-status', 'Scoring…');
  try {
    const q = rapid.questions[rapid.index];
    const ev = await evaluateAnswer(rapid.role, q, answer);
    await recordScore(rapid.role, ev);
    rapid.scores.push(ev.overall);
    rapid.index += 1;

    let html = feedbackHtml(ev, undefined, true);
    if (rapid.index >= rapid.questions.length) {
      const avgScore = Math.round(rapid.scores.reduce((s, x) => s + x, 0) / rapid.scores.length);
      html += '<p><strong>🏁 Rapid-fire done.</strong> Average: ' + avgScore + '/100 (' + verdictFor(avgScore).label + '). See the Progress tab for your trend.</p>';
      rapid = null;
      $('rapid-question').textContent = 'Round complete.';
    } else {
      $('rapid-question').textContent = 'Q' + (rapid.index + 1) + '/' + rapid.questions.length + ': ' + rapid.questions[rapid.index];
    }
    $('rapid-feedback').innerHTML = html;
    $('rapid-feedback').classList.remove('hidden');
    $('rapid-answer').value = '';
    setStatus('rapid-status', '');
  } catch (e) {
    setStatus('rapid-status', e.message);
  } finally {
    btn.disabled = false;
  }
});

/* ============================ INIT ============================ */
// On popup open: restore key/tone/interview, and pick up any job text sent
// by the right-click menu (background.js → "pendingJobText").
(async function init() {
  const stored = await storageGet(['geminiApiKey', 'tone', 'interviewState', 'pendingJobText', 'candidateProfile']);
  if (stored.geminiApiKey) {
    $('api-key').value = stored.geminiApiKey;
    setStatus('key-status', 'A key is already saved in this browser.', true);
  }
  if (stored.tone) $('tone-select').value = stored.tone;
  if (stored.interviewState) {
    interview = stored.interviewState;
    renderInterview();
  }
  if (stored.candidateProfile) {
    $('profile-note').classList.remove('hidden');
  }
  if (stored.pendingJobText) {
    $('job-text').value = stored.pendingJobText;
    await storageRemove(['pendingJobText', 'pendingJobAt']);
    if (chrome.action && chrome.action.setBadgeText) chrome.action.setBadgeText({ text: '' });
    activateTab('job');
    setStatus('job-status', 'Job text loaded from your right-click selection. Click "Check my match".', true);
  }
})();
