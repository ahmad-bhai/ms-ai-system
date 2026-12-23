// api/index.js - MAGIC SCRIPTS AI BOT (Fast, Plain Text, Image Gen/Edit, Edit-Msg, Commands)

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const TEXT_MODEL = (process.env.GEMINI_MODEL || "gemini-3.5-flash-lite").trim();
const IMAGE_MODEL = (process.env.GEMINI_IMAGE_MODEL || "gemini-2.5-flash-image").trim();

const seenUpdates = new Map();
const chatHistory = new Map();
const stats = { messages: 0, images: 0, edits: 0 };

function isDuplicateUpdate(key) {
  if (!key) return false;
  const now = Date.now();
  for (const [k, ts] of seenUpdates.entries()) {
    if (now - ts > 3 * 60 * 1000) seenUpdates.delete(k);
  }
  if (seenUpdates.has(key)) return true;
  seenUpdates.set(key, now);
  return false;
}

function getFullName(from) {
  if (!from) return "Friend";
  const parts = [from.first_name, from.last_name].filter(Boolean);
  return parts.length ? parts.join(" ") : (from.username || "Friend");
}

function stripFormatting(text) {
  return String(text || "")
    .replace(/\*\*(.*?)\*\*/g, "$1")
    .replace(/__(.*?)__/g, "$1")
    .replace(/~~(.*?)~~/g, "$1")
    .replace(/`{1,3}(.*?)`{1,3}/gs, "$1")
    .replace(/^#{1,6}\s*/gm, "")
    .replace(/\*/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function pushHistory(chatId, role, text) {
  if (!chatId || !text) return;
  const arr = chatHistory.get(chatId) || [];
  arr.push({ role, text: text.slice(0, 800) });
  if (arr.length > 8) arr.splice(0, arr.length - 8);
  chatHistory.set(chatId, arr);
}

async function tgFormCall(method, fields) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) {
    if (v !== undefined && v !== null) form.append(k, v);
  }
  return fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(15000)
  });
}

async function tgJsonCall(method, payload) {
  return fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(10000)
  });
}

async function sendChatAction(chatId, action, businessConnectionId) {
  try {
    const payload = { chat_id: chatId, action };
    if (businessConnectionId) payload.business_connection_id = businessConnectionId;
    await tgJsonCall("sendChatAction", payload);
  } catch (_) {}
}

async function sendReply(chatId, text, replyToMessageId, businessConnectionId) {
  const clean = stripFormatting(text).slice(0, 4000) || "Done.";
  const payload = { chat_id: chatId, text: clean };
  if (replyToMessageId) {
    payload.reply_parameters = { message_id: replyToMessageId, allow_sending_without_reply: true };
  }
  if (businessConnectionId) payload.business_connection_id = businessConnectionId;
  const res = await tgJsonCall("sendMessage", payload);
  if (!res.ok) console.error("sendMessage error:", res.status, await res.text());
}

async function sendPhotoBuffer(chatId, buffer, mimeType, caption, replyToMessageId, businessConnectionId) {
  const ext = (mimeType || "image/png").includes("jpeg") ? "jpg" : "png";
  const blob = new Blob([buffer], { type: mimeType || "image/png" });
  const fields = {
    chat_id: String(chatId),
    photo: blob
  };
  const cleanCaption = stripFormatting(caption || "").slice(0, 1000);
  if (cleanCaption) fields.caption = cleanCaption;
  if (replyToMessageId) fields.reply_to_message_id = String(replyToMessageId);
  if (businessConnectionId) fields.business_connection_id = String(businessConnectionId);

  const res = await tgFormCall("sendPhoto", fields);
  if (!res.ok) console.error("sendPhoto error:", res.status, await res.text());
}

async function downloadTelegramFile(fileId) {
  const infoRes = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/getFile?file_id=${encodeURIComponent(fileId)}`, {
    signal: AbortSignal.timeout(8000)
  });
  const info = await infoRes.json();
  const filePath = info?.result?.file_path;
  if (!filePath) return null;

  const fileRes = await fetch(`https://api.telegram.org/file/bot${BOT_TOKEN}/${filePath}`, {
    signal: AbortSignal.timeout(12000)
  });
  if (!fileRes.ok) return null;
  const arrBuf = await fileRes.arrayBuffer();
  const mimeType = filePath.endsWith(".jpg") || filePath.endsWith(".jpeg") ? "image/jpeg" : "image/png";
  return { buffer: Buffer.from(arrBuf), mimeType };
}

async function generateOrEditImage(prompt, sourceImage, fullName) {
  const parts = [];
  if (sourceImage) {
    parts.push({
      inlineData: {
        mimeType: sourceImage.mimeType,
        data: sourceImage.buffer.toString("base64")
      }
    });
    parts.push({ text: `Edit this image cleanly: ${prompt}` });
  } else {
    parts.push({ text: `Create a clean, high-quality image: ${prompt}` });
  }

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(IMAGE_MODEL)}:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ role: "user", parts }],
      generationConfig: { responseModalities: ["TEXT", "IMAGE"] }
    }),
    signal: AbortSignal.timeout(25000)
  });

  if (!res.ok) {
    throw new Error(`Image API ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }

  const data = await res.json();
  const outParts = data?.candidates?.[0]?.content?.parts || [];
  let imagePart = null;
  let noteText = "";

  for (const p of outParts) {
    if (p.inlineData?.data && !imagePart) imagePart = p.inlineData;
    if (p.text) noteText += p.text + " ";
  }

  if (!imagePart) {
    return { ok: false, text: `Sorry ${fullName}, image could not be generated right now.` };
  }

  return {
    ok: true,
    buffer: Buffer.from(imagePart.data, "base64"),
    mimeType: imagePart.mimeType || "image/png",
    caption: stripFormatting(noteText) || `MAGIC SCRIPTS AI BOT — ${fullName}`
  };
}

async function askTextAI(chatId, prompt, fullName, isEdited) {
  const history = chatHistory.get(chatId) || [];
  const contents = history.map(h => ({
    role: h.role === "assistant" ? "model" : "user",
    parts: [{ text: h.text }]
  }));
  contents.push({
    role: "user",
    parts: [{ text: isEdited ? `[User edited their message] ${prompt}` : prompt }]
  });

  const systemInstruction = [
    "You are MAGIC SCRIPTS AI BOT.",
    `User full name: "${fullName}". Address them naturally by full name when appropriate.`,
    "Reply in the exact same language the user uses (Roman Urdu, Urdu, English, Hindi, Arabic, etc.).",
    "Never use markdown symbols like **, *, `, #, or ~~. Write clean plain text only.",
    "Be fast, clear, and concise."
  ].join(" ");

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(TEXT_MODEL)}:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      system_instruction: { parts: [{ text: systemInstruction }] },
      contents,
      generationConfig: { temperature: 0.65, maxOutputTokens: 550 }
    }),
    signal: AbortSignal.timeout(12000)
  });

  if (!res.ok) {
    throw new Error(`Text API ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }

  const data = await res.json();
  const reply = stripFormatting(data?.candidates?.[0]?.content?.parts?.[0]?.text || "");
  if (reply) {
    pushHistory(chatId, "user", prompt);
    pushHistory(chatId, "assistant", reply);
  }
  return reply || `Sorry ${fullName}, please try again.`;
}

export default async function handler(req, res) {
  if (req.method === "GET") {
    return res.status(200).json({ ok: true, bot: "MAGIC SCRIPTS AI BOT", model: TEXT_MODEL, imageModel: IMAGE_MODEL });
  }
  if (req.method !== "POST") return res.status(405).json({ ok: false });
  if (!BOT_TOKEN || !GEMINI_API_KEY) return res.status(200).json({ ok: false });

  try {
    const update = typeof req.body === "string" ? JSON.parse(req.body) : req.body;
    const isEdited = Boolean(update?.edited_message || update?.edited_business_message);
    const msg = update?.message || update?.edited_message || update?.business_message || update?.edited_business_message;
    if (!msg || msg.from?.is_bot) return res.status(200).json({ ok: true });

    const dedupeKey = `${update.update_id}:${msg.edit_date || 0}`;
    if (isDuplicateUpdate(dedupeKey)) return res.status(200).json({ ok: true, dedup: true });

    const chatId = msg.chat?.id;
    const messageId = msg.message_id;
    const businessConnectionId = msg.business_connection_id || null;
    const fullName = getFullName(msg.from);
    const rawText = (msg.text || msg.caption || "").trim();
    if (!chatId) return res.status(200).json({ ok: true });

    stats.messages += 1;

    if (rawText === "/start") {
      await sendChatAction(chatId, "typing", businessConnectionId);
      await sendReply(
        chatId,
        `Welcome ${fullName}!\n\nI am MAGIC SCRIPTS AI BOT. Ask me anything in any language, generate/edit photos, or edit your message for a fresh reply.\n\nType /help for commands.`,
        messageId,
        businessConnectionId
      );
      return res.status(200).json({ ok: true });
    }

    if (rawText === "/help") {
      await sendReply(
        chatId,
        `MAGIC SCRIPTS AI BOT Commands:\n/start - Welcome\n/help - Commands list\n/img <prompt> - Generate image\n/edit <prompt> - Edit photo (send photo with caption or reply to photo)\n/clear - Reset chat memory\n/stats - Session stats`,
        messageId,
        businessConnectionId
      );
      return res.status(200).json({ ok: true });
    }

    if (rawText === "/clear") {
      chatHistory.delete(chatId);
      await sendReply(chatId, `Chat memory cleared, ${fullName}.`, messageId, businessConnectionId);
      return res.status(200).json({ ok: true });
    }

    if (rawText === "/model") {
      await sendReply(chatId, `Text: ${TEXT_MODEL}\nImage: ${IMAGE_MODEL}`, messageId, businessConnectionId);
      return res.status(200).json({ ok: true });
    }

    if (rawText === "/stats") {
      await sendReply(
        chatId,
        `Messages: ${stats.messages}\nImages: ${stats.images}\nEdits: ${stats.edits}`,
        messageId,
        businessConnectionId
      );
      return res.status(200).json({ ok: true });
    }

    // Image Edit flow (photo + caption or replying to a photo)
    const replyPhoto = msg.reply_to_message?.photo;
    const currentPhoto = msg.photo;
    const editMatch = rawText.match(/^\/edit(?:\s+(.*))?$/i) || (currentPhoto && /^(edit|change|remove|add|fix|replace)\b/i.test(rawText) ? [rawText, rawText] : null);

    if (editMatch && (currentPhoto || replyPhoto)) {
      await sendChatAction(chatId, "upload_photo", businessConnectionId);
      const photoArr = currentPhoto || replyPhoto;
      const bestPhoto = photoArr[photoArr.length - 1];
      const fileData = await downloadTelegramFile(bestPhoto.file_id);
      const prompt = (editMatch[1] || rawText || "Enhance this photo").trim();

      if (fileData) {
        const result = await generateOrEditImage(prompt, fileData, fullName);
        if (result.ok) {
          stats.edits += 1;
          await sendPhotoBuffer(chatId, result.buffer, result.mimeType, result.caption, messageId, businessConnectionId);
          return res.status(200).json({ ok: true });
        }
        await sendReply(chatId, result.text, messageId, businessConnectionId);
        return res.status(200).json({ ok: true });
      }
    }

    // Image Generate flow (/img or natural request)
    const imgMatch = rawText.match(/^\/img(?:\s+(.*))?$/i);
    const naturalImg = /^(generate|create|draw|make)\s+(an?\s+)?(image|photo|picture|logo|pic|tasveer)\b/i.test(rawText);
    if (imgMatch || naturalImg) {
      const prompt = (imgMatch ? imgMatch[1] : rawText).trim();
      if (!prompt) {
        await sendReply(chatId, `Please write what to draw, ${fullName}. Example: /img neon magic logo`, messageId, businessConnectionId);
        return res.status(200).json({ ok: true });
      }
      await sendChatAction(chatId, "upload_photo", businessConnectionId);
      const result = await generateOrEditImage(prompt, null, fullName);
      if (result.ok) {
        stats.images += 1;
        await sendPhotoBuffer(chatId, result.buffer, result.mimeType, result.caption, messageId, businessConnectionId);
        return res.status(200).json({ ok: true });
      }
      await sendReply(chatId, result.text, messageId, businessConnectionId);
      return res.status(200).json({ ok: true });
    }

    // Normal / Edited text chat
    await sendChatAction(chatId, "typing", businessConnectionId);
    const promptText = rawText || (msg.photo ? "User sent a photo." : msg.voice ? "User sent a voice note." : msg.document ? "User sent a file." : "");
    if (!promptText) return res.status(200).json({ ok: true });

    const reply = await askTextAI(chatId, promptText, fullName, isEdited);
    await sendReply(chatId, reply, messageId, businessConnectionId);
    return res.status(200).json({ ok: true });
  } catch (err) {
    console.error("Webhook error:", err);
    return res.status(200).json({ ok: true });
  }
}
