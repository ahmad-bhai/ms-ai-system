// api/index.js - MAGIC SCRIPTS AI BOT (Vercel Serverless)

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-2.5-flash";

// Build user's full name safely
function getFullName(from) {
  if (!from) return "Friend";
  const parts = [from.first_name, from.last_name].filter(Boolean);
  return parts.length ? parts.join(" ") : (from.username || "Friend");
}

// Pick Telegram chat action based on message content / type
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

// Send Telegram chat action
async function sendChatAction(chatId, action, businessConnectionId) {
  if (!chatId || !action) return;
  const url = `https://api.telegram.org/bot${BOT_TOKEN}/sendChatAction`;
  const payload = {
    chat_id: chatId,
    action: action
  };
  if (businessConnectionId) {
    payload.business_connection_id = businessConnectionId;
  }

  try {
    await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
  } catch (err) {
    console.error("sendChatAction error:", err);
  }
}

// Send Telegram message as a quote reply
async function sendTelegramMessage(chatId, text, replyToMessageId, businessConnectionId) {
  const url = `https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`;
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
  if (businessConnectionId) {
    payload.business_connection_id = businessConnectionId;
  }

  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
  if (!res.ok) {
    const errText = await res.text();
    console.error("sendMessage error:", res.status, errText);
  }
  return res.ok;
}

// Ask Gemini AI with unrestricted topics, all-language support, and 404 model fallback
async function askGemini(userMessage, fullName) {
  const modelsToTry = [
    GEMINI_MODEL,
    "gemini-2.5-flash",
    "gemini-2.0-flash",
    "gemini-flash-latest"
  ].filter((v, i, arr) => v && arr.indexOf(v) === i);

  const systemPrompt = `
You are MAGIC SCRIPTS AI BOT, a helpful, intelligent, and friendly AI assistant.
The user's full name is "${fullName}". Address them naturally using their full name when appropriate.
Always reply in the exact same language the user writes in (English, Urdu, Roman Urdu, Hindi, Arabic, Spanish, or any other language).
Answer any question or conversation topic freely, clearly, and naturally like a smart AI assistant.
Keep replies well-structured, concise, and easy to read on Telegram.
`.trim();

  const body = {
    system_instruction: {
      parts: [{ text: systemPrompt }]
    },
    contents: [
      {
        role: "user",
        parts: [{ text: userMessage }]
      }
    ],
    generationConfig: {
      temperature: 0.7,
      maxOutputTokens: 800
    }
  };

  let lastErr = null;

  for (const model of modelsToTry) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`;
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });

    if (res.ok) {
      const data = await res.json();
      const reply = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
      return reply || `Sorry ${fullName}, I could not generate a reply right now. Please try again.`;
    }

    const errText = await res.text();
    console.error(`Gemini API error (${model}):`, res.status, errText);
    lastErr = new Error(`Gemini error ${res.status}`);

    if (res.status !== 404) {
      throw lastErr;
    }
  }

  throw lastErr || new Error("Gemini error 404");
}

export default async function handler(req, res) {
  // Health check
  if (req.method === "GET") {
    return res.status(200).json({
      ok: true,
      service: "MAGIC SCRIPTS AI BOT",
      model: GEMINI_MODEL
    });
  }

  if (req.method !== "POST") {
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  if (!BOT_TOKEN || !GEMINI_API_KEY) {
    console.error("Missing TELEGRAM_BOT_TOKEN or GEMINI_API_KEY");
    return res.status(200).json({ ok: false, error: "Server env missing" });
  }

  try {
    const update = typeof req.body === "string" ? JSON.parse(req.body) : req.body;
    const msg = update?.message || update?.business_message;

    if (!msg || msg.from?.is_bot) {
      return res.status(200).json({ ok: true });
    }

    const chatId = msg.chat?.id;
    const messageId = msg.message_id;
    const businessConnectionId = msg.business_connection_id || null;
    const fullName = getFullName(msg.from);
    const rawText = (msg.text || msg.caption || "").trim();

    if (!chatId) {
      return res.status(200).json({ ok: true });
    }

    // Detect & trigger appropriate chat action immediately
    const action = detectChatAction(msg);
    await sendChatAction(chatId, action, businessConnectionId);

    // Welcome message on /start
    if (rawText === "/start") {
      await sendTelegramMessage(
        chatId,
        `Welcome ${fullName}!\n\nI am MAGIC SCRIPTS AI BOT. You can ask me anything in any language and I will reply right away.`,
        messageId,
        businessConnectionId
      );
      return res.status(200).json({ ok: true });
    }

    // Build prompt even if user sends media without caption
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
