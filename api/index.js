// api/index.js - MAGIC SCRIPTS AI BOT (Edit-in-Place, Vision Analysis, Img Gen/Edit, Voice Analysis & TTS)

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const TEXT_MODEL = (process.env.GEMINI_MODEL || "gemini-3.5-flash-lite").trim();
const IMAGE_MODEL = (process.env.GEMINI_IMAGE_MODEL || "gemini-2.5-flash-image").trim();
const TTS_MODEL = (process.env.GEMINI_TTS_MODEL || "gemini-2.5-flash-preview-tts").trim();

const seenUpdates = new Map();
const chatHistory = new Map();
const replyMap = new Map(); // `${chatId}:${userMessageId}` -> { botMessageId, businessConnectionId }
const voicePref = new Map(); // chatId -> boolean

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

async function tgJsonCall(method, payload) {
  return fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(12000)
  });
}

async function tgFormCall(method, fields) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) {
    if (v !== undefined && v !== null) form.append(k, v);
  }
  return fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(20000)
  });
}

async function sendChatAction(chatId, action, businessConnectionId) {
  try {
    const payload = { chat_id: chatId, action };
    if (businessConnectionId) payload.business_connection_id = businessConnectionId;
    await tgJsonCall("sendChatAction", payload);
  } catch (_) {}
}

async function sendOrEditText(chatId, userMessageId, text, businessConnectionId, isEdited) {
  const clean = stripFormatting(text).slice(0, 4000) || "Done.";
  const mapKey = `${chatId}:${userMessageId}`;
  const prev = replyMap.get(mapKey);

  if (isEdited && prev?.botMessageId) {
    const editPayload = {
      chat_id: chatId,
      message_id: prev.botMessageId,
      text: clean
    };
    if (businessConnectionId || prev.businessConnectionId) {
      editPayload.business_connection_id = businessConnectionId || prev.businessConnectionId;
    }
    const editRes = await tgJsonCall("editMessageText", editPayload);
    if (editRes.ok) return prev.botMessageId;
  }

  const sendPayload = {
    chat_id: chatId,
    text: clean,
    reply_parameters: { message_id: userMessageId, allow_sending_without_reply: true }
  };
  if (businessConnectionId) sendPayload.business_connection_id = businessConnectionId;

  const res = await tgJsonCall("sendMessage", sendPayload);
  if (!res.ok) {
    console.error("sendMessage error:", res.status, await res.text());
    return null;
  }
  const data = await res.json().catch(() => null);
  const botMessageId = data?.result?.message_id || null;
  if (botMessageId) {
    replyMap.set(mapKey, { botMessageId, businessConnectionId });
  }
  return botMessageId;
}

async function sendPhotoBuffer(chatId, buffer, mimeType, caption, replyToMessageId, businessConnectionId) {
  const ext = (mimeType || "image/png").includes("jpeg") ? "jpg" : "png";
  const blob = new Blob([buffer], { type: mimeType || "image/png" });
  const fields = {
    chat_id: String(chatId),
    photo: new File([blob], `magic.${ext}`, { type: mimeType || "image/png" })
  };
  const cleanCaption = stripFormatting(caption || "").slice(0, 1000);
  if (cleanCaption) fields.caption = cleanCaption;
  if (replyToMessageId) fields.reply_to_message_id = String(replyToMessageId);
  if (businessConnectionId) fields.business_connection_id = String(businessConnectionId);

  const res = await tgFormCall("sendPhoto", fields);
  if (!res.ok) {
    console.error("sendPhoto error:", res.status, await res.text());
    return false;
  }
  return true;
}

async function sendVoiceBuffer(chatId, buffer, mimeType, replyToMessageId, businessConnectionId) {
  const isOgg = (mimeType || "").includes("ogg");
  const ext = isOgg ? "ogg" : "wav";
  const blob = new Blob([buffer], { type: mimeType || "audio/ogg" });
  const fields = {
    chat_id: String(chatId),
    voice: new File([blob], `reply.${ext}`, { type: mimeType || "audio/ogg" })
  };
  if (replyToMessageId) fields.reply_to_message_id = String(replyToMessageId);
  if (businessConnectionId) fields.business_connection_id = String(businessConnectionId);

  const res = await tgFormCall("sendVoice", fields);
  if (!res.ok) {
    console.error("sendVoice error:", res.status, await res.text());
    return false;
  }
  return true;
}

async function downloadTelegramFile(fileId, fallbackMime) {
  const infoRes = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/getFile?file_id=${encodeURIComponent(fileId)}`, {
    signal: AbortSignal.timeout(8000)
  });
  const info = await infoRes.json();
  const filePath = info?.result?.file_path;
  if (!filePath) return null;

  const fileRes = await fetch(`https://api.telegram.org/file/bot${BOT_TOKEN}/${filePath}`, {
    signal: AbortSignal.timeout(15000)
  });
  if (!fileRes.ok) return null;
  const arrBuf = await fileRes.arrayBuffer();

  let mimeType = fallbackMime || "application/octet-stream";
  if (filePath.endsWith(".jpg") || filePath.endsWith(".jpeg")) mimeType = "image/jpeg";
  else if (filePath.endsWith(".png")) mimeType = "image/png";
  else if (filePath.endsWith(".ogg") || filePath.endsWith(".oga")) mimeType = "audio/ogg";
  else if (filePath.endsWith(".mp3")) mimeType = "audio/mpeg";
  else if (filePath.endsWith(".m4a")) mimeType = "audio/mp4";

  return { buffer: Buffer.from(arrBuf), mimeType };
}

async function askGeminiMultimodal({ chatId, prompt, fullName, media, isEdited }) {
  const history = chatHistory.get(chatId) || [];
  const contents = history.map(h => ({
    role: h.role === "assistant" ? "model" : "user",
    parts: [{ text: h.text }]
  }));

  const parts = [];
  if (media?.buffer) {
    parts.push({
      inlineData: {
        mimeType: media.mimeType,
        data: media.buffer.toString("base64")
      }
    });
  }
  parts.push({ text: isEdited ? `[User edited their message] ${prompt}` : prompt });
  contents.push({ role: "user", parts });

  const systemInstruction = [
    "You are MAGIC SCRIPTS AI BOT.",
    `User full name: "${fullName}". Address them naturally when appropriate.`,
    "Reply in the exact same language the user uses (Roman Urdu, Urdu, English, Hindi, Arabic, etc.).",
    "IDENTITY & OFFICIAL INFO (always answer naturally in the user's language when asked): If anyone asks who made you, who created you, or who your owner is, state that you were created by Magic Scripts company and your owner is Ahmad Bhai. If anyone asks for the official link, share https://magic-scripts-online.vercel.app/. If anyone asks for official contact, share @AhmadBhai1 and @Magic_Scripts.",
    "When given a photo, analyze it accurately (objects, text, context, details) and answer the user's question.",
    "When given a voice note or audio, listen and analyze what was said, then reply helpfully.",
    "Never use markdown symbols like **, *, `, #, or ~~. Write clean plain text only."
  ].join(" ");

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(TEXT_MODEL)}:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      system_instruction: { parts: [{ text: systemInstruction }] },
      contents,
      generationConfig: { temperature: 0.65, maxOutputTokens: 700 }
    }),
    signal: AbortSignal.timeout(18000)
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
    return { ok: false, text: `Image API ${res.status}: ${(await res.text()).slice(0, 180)}` };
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
    return { ok: false, text: `Sorry ${fullName}, image generation is not available on this key right now.` };
  }

  return {
    ok: true,
    buffer: Buffer.from(imagePart.data, "base64"),
    mimeType: imagePart.mimeType || "image/png",
    caption: stripFormatting(noteText) || `MAGIC SCRIPTS AI BOT — ${fullName}`
  };
}

async function synthesizeVoice(text) {
  const spoken = stripFormatting(text).slice(0, 600);
  if (!spoken) return null;

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(TTS_MODEL)}:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: spoken }] }],
      generationConfig: {
        responseModalities: ["AUDIO"],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName: "Aoede" }
          }
        }
      }
    }),
    signal: AbortSignal.timeout(20000)
  });

  if (!res.ok) return null;
  const data = await res.json();
  const audioPart = data?.candidates?.[0]?.content?.parts?.find(p => p.inlineData?.data)?.inlineData;
  if (!audioPart?.data) return null;

  return {
    buffer: Buffer.from(audioPart.data, "base64"),
    mimeType: audioPart.mimeType || "audio/ogg"
  };
}

export default async function handler(req, res) {
  if (req.method === "GET") {
    return res.status(200).json({ ok: true, bot: "MAGIC SCRIPTS AI BOT", model: TEXT_MODEL, imageModel: IMAGE_MODEL, ttsModel: TTS_MODEL });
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

    if (rawText === "/start") {
      await sendChatAction(chatId, "typing", businessConnectionId);
      await sendOrEditText(
        chatId,
        messageId,
        `Welcome ${fullName}!\n\nI am MAGIC SCRIPTS AI BOT. Send text, photos for analysis, voice notes, or use /img and /edit. Editing your message edits my reply too.`,
        businessConnectionId,
        isEdited
      );
      return res.status(200).json({ ok: true });
    }

    if (rawText === "/help") {
      await sendOrEditText(
        chatId,
        messageId,
        `Commands:\n/img <prompt> - Generate image\n/edit <prompt> - Edit photo (send photo or reply to photo)\n/voice on | off - Auto voice replies\n/clear - Clear chat memory`,
        businessConnectionId,
        isEdited
      );
      return res.status(200).json({ ok: true });
    }

    if (rawText === "/clear") {
      chatHistory.delete(chatId);
      await sendOrEditText(chatId, messageId, `Chat memory cleared, ${fullName}.`, businessConnectionId, isEdited);
      return res.status(200).json({ ok: true });
    }

    if (/^\/voice\s+(on|off)$/i.test(rawText)) {
      const enabled = /on$/i.test(rawText);
      voicePref.set(chatId, enabled);
      await sendOrEditText(chatId, messageId, `Voice replies ${enabled ? "ON" : "OFF"}, ${fullName}.`, businessConnectionId, isEdited);
      return res.status(200).json({ ok: true });
    }

    // 1) Image Edit flow (photo + /edit or reply to photo + /edit)
    const replyPhoto = msg.reply_to_message?.photo;
    const currentPhoto = msg.photo;
    const editMatch = rawText.match(/^\/edit(?:\s+(.*))?$/i);
    if (editMatch && (currentPhoto || replyPhoto)) {
      await sendChatAction(chatId, "upload_photo", businessConnectionId);
      const photoArr = currentPhoto || replyPhoto;
      const bestPhoto = photoArr[photoArr.length - 1];
      const fileData = await downloadTelegramFile(bestPhoto.file_id, "image/jpeg");
      const prompt = (editMatch[1] || "Enhance this image").trim();
      if (fileData) {
        const out = await generateOrEditImage(prompt, fileData, fullName);
        if (out.ok) {
          await sendPhotoBuffer(chatId, out.buffer, out.mimeType, out.caption, messageId, businessConnectionId);
        } else {
          await sendOrEditText(chatId, messageId, out.text, businessConnectionId, isEdited);
        }
        return res.status(200).json({ ok: true });
      }
    }

    // 2) Image Generate flow (/img or explicit draw/generate prompt)
    const imgMatch = rawText.match(/^\/img(?:\s+(.*))?$/i);
    const naturalImg = /^(generate|create|draw|make)\s+(an?\s+)?(image|photo|picture|logo|pic|tasveer)\b/i.test(rawText);
    if (imgMatch || naturalImg) {
      const prompt = (imgMatch ? imgMatch[1] : rawText).trim();
      if (!prompt) {
        await sendOrEditText(chatId, messageId, `Example: /img neon magic logo`, businessConnectionId, isEdited);
        return res.status(200).json({ ok: true });
      }
      await sendChatAction(chatId, "upload_photo", businessConnectionId);
      const out = await generateOrEditImage(prompt, null, fullName);
      if (out.ok) {
        await sendPhotoBuffer(chatId, out.buffer, out.mimeType, out.caption, messageId, businessConnectionId);
      } else {
        await sendOrEditText(chatId, messageId, out.text, businessConnectionId, isEdited);
      }
      return res.status(200).json({ ok: true });
    }

    // 3) Voice / Audio Analysis + Optional Voice Reply
    const audioObj = msg.voice || msg.audio;
    if (audioObj) {
      await sendChatAction(chatId, "record_voice", businessConnectionId);
      const audioFile = await downloadTelegramFile(audioObj.file_id, audioObj.mime_type || "audio/ogg");
      if (audioFile) {
        const prompt = rawText || "Listen to this voice message, understand it, and reply directly.";
        const reply = await askGeminiMultimodal({ chatId, prompt, fullName, media: audioFile, isEdited });
        await sendOrEditText(chatId, messageId, reply, businessConnectionId, isEdited);

        if (voicePref.get(chatId) !== false) {
          await sendChatAction(chatId, "upload_voice", businessConnectionId);
          const voiceOut = await synthesizeVoice(reply);
          if (voiceOut) {
            await sendVoiceBuffer(chatId, voiceOut.buffer, voiceOut.mimeType, messageId, businessConnectionId);
          }
        }
        return res.status(200).json({ ok: true });
      }
    }

    // 4) Photo Analysis (user sends image + asks "ye kya hai?" etc.)
    if (currentPhoto?.length) {
      await sendChatAction(chatId, "typing", businessConnectionId);
      const bestPhoto = currentPhoto[currentPhoto.length - 1];
      const imgFile = await downloadTelegramFile(bestPhoto.file_id, "image/jpeg");
      if (imgFile) {
        const prompt = rawText || "Analyze this image clearly and explain what is in it.";
        const reply = await askGeminiMultimodal({ chatId, prompt, fullName, media: imgFile, isEdited });
        await sendOrEditText(chatId, messageId, reply, businessConnectionId, isEdited);
        return res.status(200).json({ ok: true });
      }
    }

    // 5) Normal / Edited Text Chat
    if (!rawText) return res.status(200).json({ ok: true });
    const wantsVoice = voicePref.get(chatId) === true || /\b(voice|audio)\s*(reply|mein bolo|bhejo)\b/i.test(rawText);
    await sendChatAction(chatId, wantsVoice ? "record_voice" : "typing", businessConnectionId);

    const reply = await askGeminiMultimodal({ chatId, prompt: rawText, fullName, media: null, isEdited });
    await sendOrEditText(chatId, messageId, reply, businessConnectionId, isEdited);

    if (wantsVoice) {
      await sendChatAction(chatId, "upload_voice", businessConnectionId);
      const voiceOut = await synthesizeVoice(reply);
      if (voiceOut) {
        await sendVoiceBuffer(chatId, voiceOut.buffer, voiceOut.mimeType, messageId, businessConnectionId);
      }
    }

    return res.status(200).json({ ok: true });
  } catch (err) {
    console.error("Webhook error:", err);
    return res.status(200).json({ ok: true });
  }
}
