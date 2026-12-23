// api/index.js - MAGIC SCRIPTS AI Support Bot (Vercel Serverless)

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-2.0-flash";

// Strictly scoped system prompt for Magic Scripts & Quotex
const SYSTEM_PROMPT = `
You are the official AI assistant for MAGIC SCRIPTS.
Reply concisely in the user's language (Roman Urdu, English, or Urdu). Be friendly, direct, and helpful.

STRICT SCOPE:
- ONLY answer questions related to MAGIC SCRIPTS, its tools/bots, and Quotex scripts (Demo to Live, feedbacks, mail sender, partner bot, BNB Pay, downloader, etc.).
- If the user asks about anything unrelated (politics, coding homework, weather, jokes, general AI chat, other brokers/topics), politely decline in one short line and steer them back to MAGIC SCRIPTS or Quotex scripts.

PRICING (always state exact prices when asked):
- All scripts: $30 per month
- Just Demo to Live: $15 per month

OFFICIAL LINKS / CONTACT (share when relevant):
- Telegram: @Magic_Scripts
- WhatsApp: +923316346879

Never invent features, discounts, or prices not listed above.
`.trim();

async function sendTelegramMessage(chatId, text, replyToMessageId) {
  const url = `https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`;
  const payload = {
    chat_id: chatId,
    text: text.slice(0, 4000)
  };
  if (replyToMessageId) {
    payload.reply_to_message_id = replyToMessageId;
  }

  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
  return res.ok;
}

async function askGemini(userMessage) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`;

  const body = {
    system_instruction: {
      parts: [{ text: SYSTEM_PROMPT }]
    },
    contents: [
      {
        role: "user",
        parts: [{ text: userMessage }]
      }
    ],
    generationConfig: {
      temperature: 0.4,
      maxOutputTokens: 300
    }
  };

  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });

  if (!res.ok) {
    const errText = await res.text();
    console.error("Gemini API error:", res.status, errText);
    throw new Error(`Gemini error ${res.status}`);
  }

  const data = await res.json();
  const reply = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
  return reply || "Sorry, please ask about MAGIC SCRIPTS or Quotex scripts.";
}

export default async function handler(req, res) {
  // Health check
  if (req.method === "GET") {
    return res.status(200).json({
      ok: true,
      service: "MAGIC SCRIPTS AI Bot",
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

    if (!msg || !msg.text || msg.from?.is_bot) {
      return res.status(200).json({ ok: true });
    }

    const chatId = msg.chat?.id;
    const text = msg.text.trim();

    if (text === "/start") {
      await sendTelegramMessage(
        chatId,
        "Welcome to MAGIC SCRIPTS AI!\n\nAsk me anything about MAGIC SCRIPTS or Quotex scripts (features, setup, or pricing).\n\n• All Scripts: $30/month\n• Just Demo to Live: $15/month\n\nContact: @Magic_Scripts",
        msg.message_id
      );
      return res.status(200).json({ ok: true });
    }

    const reply = await askGemini(text);
    await sendTelegramMessage(chatId, reply, msg.message_id);

    return res.status(200).json({ ok: true });
  } catch (err) {
    console.error("Webhook error:", err);
    // Always return 200 to Telegram so it doesn't spam retries
    return res.status(200).json({ ok: true });
  }
}
