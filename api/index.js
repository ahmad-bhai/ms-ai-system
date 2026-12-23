// api/index.js - MAGIC SCRIPTS AI BOT (Fast, Timeout-Safe, Interactions + Fallback)

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-2.5-flash";
const INTERACTIONS_URL = "https://generativelanguage.googleapis.com/v1beta/interactions";

const seenUpdates = new Map();

function isDuplicateUpdate(updateId) {
  if (!updateId) return false;
  const now = Date.now();
  for (const [k, ts] of seenUpdates.entries()) {
    if (now - ts > 5 * 60 * 1000) seenUpdates.delete(k);
  }
  if (seenUpdates.has(updateId)) return true;
  seenUpdates.set(updateId, now);
  return false;
}

function getFullName(from) {
  if (!from) return "Friend";
  const parts = [from.first_name, from.last_name].filter(Boolean);
  return parts.length ? parts.join(" ") : (from.username || "Friend");
}

function detectChatAction(msg) {
  if (msg.photo) return "upload_photo";
  if (msg.video) return "upload_video";
  if (msg.voice || msg.audio) return "upload_voice";
  if (msg.video_note) return "upload_video_note";
  if (msg.document) return "upload_document";

  const text = (msg.text || msg.caption || "").toLowerCase();
  if (/(photo|image|picture|pic|tasveer|tasvir)/i.test(text)) return "upload_photo";
  if (/(video|clip|reel|short)/i.test(text)) return "upload_video";
  if (/(voice|audio|sound|song|music|mp3)/i.test(text)) return "upload_voice";
  if (/(video note|circle video|round video)/i.test(text)) return "upload_video_note";
  if (/(file|pdf|doc|document|zip|script)/i.test(text)) return "upload_document";
  return "typing";
}

async function tgCall(method, payload) {
  const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(8000)
  });
  return res;
}

async function sendChatAction(chatId, action, businessConnectionId) {
  try {
    const payload = { chat_id: chatId, action };
    if (businessConnectionId) payload.business_connection_id = businessConnectionId;
    await tgCall("sendChatAction", payload);
  } catch (_) {}
}

async function sendTelegramMessage(chatId, text, replyToMessageId, businessConnectionId) {
  const payload = {
    chat_id: chatId,
    text: String(text || "").slice(0, 4000)
  };
  if (replyToMessageId) {
    payload.reply_parameters = {
      message_id: replyToMessageId,
      allow_sending_without_reply: true
    };
  }
  if (businessConnectionId) payload.business_connection_id = businessConnectionId;

  const res = await tgCall("sendMessage", payload);
  if (!res.ok) {
    console.error("sendMessage error:", res.status, await res.text());
  }
  return res.ok;
}

function extractInteractionText(data) {
  if (!data || typeof data !== "object") return "";
  if (typeof data.output_text === "string" && data.output_text.trim()) return data.output_text.trim();
  const list = Array.isArray(data.outputs) ? data.outputs : Array.isArray(data.output) ? data.output : [];
  for (let i = list.length - 1; i >= 0; i--) {
    const item = list[i];
    if (!item) continue;
    if (typeof item.text === "string" && item.text.trim()) return item.text.trim();
    if (Array.isArray(item.content)) {
      const joined = item.content.map(c => (typeof c === "string" ? c : c?.text || "")).join("").trim();
      if (joined) return joined;
    }
  }
  return "";
}

async function tryInteractions(model, systemInstruction, userMessage) {
  const res = await fetch(INTERACTIONS_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": GEMINI_API_KEY
    },
    body: JSON.stringify({
      model,
      system_instruction: systemInstruction,
      input: userMessage
    }),
    signal: AbortSignal.timeout(12000)
  });

  if (!res.ok) {
    const txt = await res.text();
    const err = new Error(`Interactions ${res.status}: ${txt.slice(0, 200)}`);
    err.status = res.status;
    throw err;
  }
  return extractInteractionText(await res.json());
}

async function tryGenerateContent(model, systemInstruction, userMessage) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      system_instruction: { parts: [{ text: systemInstruction }] },
      contents: [{ role: "user", parts: [{ text: userMessage }] }],
      generationConfig: { temperature: 0.7, maxOutputTokens: 800 }
    }),
    signal: AbortSignal.timeout(12000)
  });

  if (!res.ok) {
    const txt = await res.text();
    const err = new Error(`GenerateContent ${res.status}: ${txt.slice(0, 200)}`);
    err.status = res.status;
    throw err;
  }
  const data = await res.json();
  return data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || "";
}

async function askGemini(userMessage, fullName) {
  const systemInstruction = `
You are MAGIC SCRIPTS AI BOT, a helpful, intelligent, and friendly AI assistant.
The user's full name is "${fullName}". Address them naturally using their full name when appropriate.
Always reply in the exact same language the user writes in (English, Urdu, Roman Urdu, Hindi, Arabic, Spanish, or any other language).
Answer any question or conversation topic freely, clearly, and naturally like a smart AI assistant.
Keep replies well-structured, concise, and easy to read on Telegram.
`.trim();

  // 1) Try Interactions API with configured model
  try {
    const text = await tryInteractions(GEMINI_MODEL, systemInstruction, userMessage);
    if (text) return text;
  } catch (err) {
    console.error("Interactions failed:", err.message);
  }

  // 2) Single fast fallback to generateContent (no 4-model retry storm)
  const fallbackModel = GEMINI_MODEL.startsWith("gemini-") ? GEMINI_MODEL : "gemini-2.5-flash";
  const text = await tryGenerateContent(fallbackModel, systemInstruction, userMessage);
  return text || `Sorry ${fullName}, I could not generate a reply right now.`;
}

export default async function handler(req, res) {
  if (req.method === "GET") {
    return res.status(200).json({ ok: true, service: "MAGIC SCRIPTS AI BOT", model: GEMINI_MODEL });
  }
  if (req.method !== "POST") {
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  if (!BOT_TOKEN || !GEMINI_API_KEY) {
    return res.status(200).json({ ok: false, error: "Server env missing" });
  }

  try {
    const update = typeof req.body === "string" ? JSON.parse(req.body) : req.body;
    if (isDuplicateUpdate(update?.update_id)) {
      return res.status(200).json({ ok: true, dedup: true });
    }

    const msg = update?.message || update?.business_message;
    if (!msg || msg.from?.is_bot) return res.status(200).json({ ok: true });

    const chatId = msg.chat?.id;
    const messageId = msg.message_id;
    const businessConnectionId = msg.business_connection_id || null;
    const fullName = getFullName(msg.from);
    const rawText = (msg.text || msg.caption || "").trim();
    if (!chatId) return res.status(200).json({ ok: true });

    await sendChatAction(chatId, detectChatAction(msg), businessConnectionId);

    if (rawText === "/start") {
      await sendTelegramMessage(
        chatId,
        `Welcome ${fullName}!\n\nI am MAGIC SCRIPTS AI BOT. You can ask me anything in any language and I will reply right away.`,
        messageId,
        businessConnectionId
      );
      return res.status(200).json({ ok: true });
    }

    let promptText = rawText;
    if (!promptText) {
      if (msg.photo) promptText = "The user sent a photo without a caption.";
      else if (msg.video) promptText = "The user sent a video without a caption.";
      else if (msg.voice) promptText = "The user sent a voice message.";
      else if (msg.audio) promptText = "The user sent an audio file.";
      else if (msg.video_note) promptText = "The user sent a video note.";
      else if (msg.document) promptText = "The user sent a document/file.";
      else return res.status(200).json({ ok: true });
    }

    const reply = await askGemini(promptText, fullName);
    await sendTelegramMessage(chatId, reply, messageId, businessConnectionId);
    return res.status(200).json({ ok: true });
  } catch (err) {
    console.error("Webhook error:", err);
    return res.status(200).json({ ok: true });
  }
}
