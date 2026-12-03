/**
 * gemini.ts — the only file that talks to Google Gemini.
 *
 * What this file does:
 *   Wraps the Gemini API in simple functions:
 *     askGemini(prompt)                 → plain text reply
 *     askGeminiJson(prompt)             → parsed JSON reply
 *     askGeminiWithAudio(prompt, audio) → reply about an audio clip
 *                                          (voice-note transcription
 *                                          + evaluation)
 *   Everything else in the bot just calls these — if we ever change
 *   AI provider, only this file changes.
 *
 * The client is created lazily (on first use) so that index.ts can
 * check the environment variables first and print a clean, friendly
 * error if a key is missing.
 */
import { GoogleGenerativeAI, GenerativeModel, Part } from "@google/generative-ai";

// Model name is configurable via env; gemini-1.5-flash is the free-tier default.
const MODEL_NAME = process.env.GEMINI_MODEL || "gemini-1.5-flash";

let genAI: GoogleGenerativeAI | null = null;
let textModel: GenerativeModel | null = null;
let jsonModel: GenerativeModel | null = null;

function getGenAI(): GoogleGenerativeAI {
  if (genAI) return genAI;

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error(
      "❌ GEMINI_API_KEY is missing. Copy .env.example to .env and add your Gemini API key from https://aistudio.google.com/apikey"
    );
  }

  genAI = new GoogleGenerativeAI(apiKey);
  return genAI;
}

function getTextModel(): GenerativeModel {
  if (!textModel) {
    textModel = getGenAI().getGenerativeModel({ model: MODEL_NAME });
  }
  return textModel;
}

function getJsonModel(): GenerativeModel {
  if (!jsonModel) {
    // responseMimeType forces the model to reply with pure JSON,
    // which makes parsing scores/profiles far more reliable.
    jsonModel = getGenAI().getGenerativeModel({
      model: MODEL_NAME,
      generationConfig: { responseMimeType: "application/json" },
    });
  }
  return jsonModel;
}

/** Send one prompt to Gemini and return its text reply. */
export async function askGemini(prompt: string): Promise<string> {
  const result = await getTextModel().generateContent(prompt);
  const text = result.response.text().trim();
  if (!text) {
    throw new Error("Gemini returned an empty response.");
  }
  return text;
}

/**
 * Send one prompt and parse the reply as JSON.
 * Returns the parsed value (caller validates the shape).
 */
export async function askGeminiJson(prompt: string): Promise<unknown> {
  const result = await getJsonModel().generateContent(prompt);
  const text = result.response.text().trim();
  if (!text) {
    throw new Error("Gemini returned an empty response.");
  }
  // Even in JSON mode, strip code fences defensively.
  const cleaned = text.replace(/```json|```/g, "").trim();
  return JSON.parse(cleaned) as unknown;
}

/**
 * Send a prompt together with an audio clip (Telegram voice note).
 * Gemini transcribes and reasons about the audio in one call.
 *
 * Note on formats: Telegram voice notes are OGG/Opus. Gemini accepts
 * audio via inlineData; we pass the mime type Telegram reports
 * (usually "audio/ogg"). If a future Gemini version rejects Opus,
 * this is the single place to add a conversion step.
 */
export async function askGeminiWithAudio(
  prompt: string,
  audio: Buffer,
  mimeType: string
): Promise<unknown> {
  const parts: Part[] = [
    { text: prompt },
    {
      inlineData: {
        data: audio.toString("base64"),
        mimeType: mimeType || "audio/ogg",
      },
    },
  ];
  const result = await getJsonModel().generateContent(parts);
  const text = result.response.text().trim();
  if (!text) {
    throw new Error("Gemini returned an empty response for the audio.");
  }
  const cleaned = text.replace(/```json|```/g, "").trim();
  return JSON.parse(cleaned) as unknown;
}
