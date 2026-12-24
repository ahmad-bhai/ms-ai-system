// api/index.js - MAGIC SCRIPTS AI BOT (Full Intelligence, Copy Fix, Inline Feedback, HTML, Edit-in-Place, Vision, Img, Voice, File/PDF)

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const TEXT_MODEL = (process.env.GEMINI_MODEL || "gemini-3.5-flash-lite").trim();
const IMAGE_MODEL = (process.env.GEMINI_IMAGE_MODEL || "gemini-2.5-flash-image").trim();
const TTS_MODEL = (process.env.GEMINI_TTS_MODEL || "gemini-2.5-flash-preview-tts").trim();
const OFFICIAL_URL = "https://magic-scripts-online.vercel.app/";

const seenUpdates = new Map();
const chatHistory = new Map();
const replyMap = new Map();      // `${chatId}:${userMessageId}` -> { botMessageId, businessConnectionId }
const botResponses = new Map();  // `${chatId}:${botMessageId}` -> plainText
const voicePref = new Map();     // chatId -> boolean
const thinkPref = new Map();     // chatId -> "low" | "med" | "high"
const feedbackStore = new Map(); // `${chatId}:${botMessageId}` -> "up" | "down"

const ALLOWED_EXTS = new Set([
  "txt", "md", "json", "csv", "log", "xml", "yaml", "yml", "ini", "env",
  "js", "mjs", "ts", "jsx", "tsx", "py", "html", "css", "sql", "sh", "bat",
  "php", "java", "c", "cpp", "h", "go", "rs", "rb", "kt", "swift", "pdf"
]);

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

function escapeHtml(text) {
  return String(text || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function mentionHtml(from) {
  const name = escapeHtml(getFullName(from));
  if (from?.id) return `<a href="tg://user?id=${from.id}">${name}</a>`;
  return from?.username ? `@${escapeHtml(from.username)}` : name;
}

function sanitizeTelegramHtml(input) {
  let s = String(input || "").trim();

  s = s
    .replace(/```([\s\S]*?)```/g, (_, c) => `<pre>${escapeHtml(c.trim())}</pre>`)
    .replace(/`([^`\n]+)`/g, (_, c) => `<code>${escapeHtml(c)}</code>`)
    .replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>")
    .replace(/~~([^~\n]+)~~/g, "<s>$1</s>")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2">$1</a>');

  const tokens = [];
  const protect = (html) => {
    const id = `@@TGTOK${tokens.length}@@`;
    tokens.push(html);
    return id;
  };

  s = s.replace(/<a\s+href="(https?:\/\/[^"\s<>]+|tg:\/\/user\?id=\d+)"\s*>([\s\S]*?)<\/a>/gi, (_, href, label) =>
    protect(`<a href="${href}">${label}</a>`)
  );

  const allowedTags = ["b", "strong", "i", "em", "u", "ins", "s", "strike", "del", "code", "pre", "blockquote", "tg-spoiler"];
  const tagRegex = new RegExp(`<(/?)(${allowedTags.join("|")})(?:\\s+[^>]*)?>`, "gi");
  s = s.replace(tagRegex, (match, slash, tag) => {
    const lower = tag.toLowerCase();
    const norm = lower === "strong" ? "b" : lower === "em" ? "i" : lower === "ins" ? "u" : (lower === "strike" || lower === "del") ? "s" : lower;
    return protect(`<${slash ? "/" : ""}${norm}>`);
  });

  s = s.replace(/</g, "&lt;").replace(/>/g, "&gt;");
  s = s.replace(/@@TGTOK(\d+)@@/g, (_, i) => tokens[Number(i)] || "");

  const stack = [];
  const tokenScan = /<\/?(b|i|u|s|code|pre|blockquote|tg-spoiler)>/gi;
  let m;
  while ((m = tokenScan.exec(s)) !== null) {
    const full = m[0].toLowerCase();
    const isClose = full.startsWith("</");
    const tag = full.replace(/^<\/?|>$/g, "");
    if (!isClose) stack.push(tag);
    else {
      const idx = stack.lastIndexOf(tag);
      if (idx !== -1) stack.splice(idx, 1);
    }
  }
  while (stack.length) s += `</${stack.pop()}>`;

  return s.replace(/\n{3,}/g, "\n\n").slice(0, 4000) || "Done.";
}

function stripToPlainText(html) {
  return String(html || "")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .trim();
}

function buildFeedbackKeyboard(chatId, botMessageId, currentVote, plainText = "") {
  const key = `${chatId}:${botMessageId}`;
  const vote = currentVote || feedbackStore.get(key) || null;
  const copyBtn = plainText
    ? { text: "\u200B Copy", copy_text: { text: String(plainText).slice(0, 4096) } }
    : { text: "\u200B Copy", callback_data: `cp:${botMessageId}` };

  return {
    inline_keyboard: [
      [
        { text: vote === "up" ? "👍 ✓" : "👍", callback_data: `fb:up:${botMessageId}` },
        { text: vote === "down" ? "👎 ✓" : "👎", callback_data: `fb:down:${botMessageId}` }
      ],
      [copyBtn]
    ]
  };
}
function buildHomeKeyboard() {
  return {
    inline_keyboard: [
      [
        { text: "🌐 Open", url: OFFICIAL_URL },
        { text: "🎨 /img", callback_data: "tip:img" },
        { text: "📄 /file", callback_data: "tip:file" }
      ],
      [
        { text: "🧠 Think: High", callback_data: "think:high" },
        { text: "🎙️ Voice Toggle", callback_data: "voice:toggle" }
      ]
    ]
  };
}

function pushHistory(chatId, role, text) {
  if (!chatId || !text) return;
  const arr = chatHistory.get(chatId) || [];
  arr.push({ role, text: stripToPlainText(text).slice(0, 900) });
  if (arr.length > 12) arr.splice(0, arr.length - 12);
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
    signal: AbortSignal.timeout(25000)
  });
}

async function answerCallback(callbackQueryId, text, showAlert = false) {
  try {
    await tgJsonCall("answerCallbackQuery", {
      callback_query_id: callbackQueryId,
      text: String(text || "").slice(0, 200),
      show_alert: showAlert
    });
  } catch (_) {}
}

async function sendChatAction(chatId, action, businessConnectionId) {
  try {
    const payload = { chat_id: chatId, action };
    if (businessConnectionId) payload.business_connection_id = businessConnectionId;
    await tgJsonCall("sendChatAction", payload);
  } catch (_) {}
}

async function applyFeedbackMarkup(chatId, botMessageId, plainText, vote, businessConnectionId) {
  const markup = buildFeedbackKeyboard(chatId, botMessageId, vote, plainText);
  let res = await tgJsonCall("editMessageReplyMarkup", {
    chat_id: chatId,
    message_id: botMessageId,
    reply_markup: markup,
    ...(businessConnectionId ? { business_connection_id: businessConnectionId } : {})
  });

  // Fallback to callback copy button if client rejects copy_text
  if (!res.ok && plainText) {
    const fallbackMarkup = buildFeedbackKeyboard(chatId, botMessageId, vote, "");
    await tgJsonCall("editMessageReplyMarkup", {
      chat_id: chatId,
      message_id: botMessageId,
      reply_markup: fallbackMarkup,
      ...(businessConnectionId ? { business_connection_id: businessConnectionId } : {})
    }).catch(() => {});
  }
}

async function sendOrEditHtml(chatId, userMessageId, htmlText, businessConnectionId, isEdited, opts = {}) {
  const formatted = sanitizeTelegramHtml(htmlText);
  const plainText = stripToPlainText(formatted);
  const mapKey = `${chatId}:${userMessageId}`;
  const prev = replyMap.get(mapKey);
  const withFeedback = opts.withFeedback !== false;

  if (isEdited && prev?.botMessageId) {
    const editPayload = {
      chat_id: chatId,
      message_id: prev.botMessageId,
      text: formatted,
      parse_mode: "HTML",
      link_preview_options: { is_disabled: false }
    };
    if (withFeedback) editPayload.reply_markup = buildFeedbackKeyboard(chatId, prev.botMessageId, null, plainText);
    if (businessConnectionId || prev.businessConnectionId) {
      editPayload.business_connection_id = businessConnectionId || prev.businessConnectionId;
    }
    const editRes = await tgJsonCall("editMessageText", editPayload);
    if (editRes.ok) {
      botResponses.set(`${chatId}:${prev.botMessageId}`, plainText);
      if (withFeedback) {
        await applyFeedbackMarkup(chatId, prev.botMessageId, plainText, null, businessConnectionId || prev.businessConnectionId);
      }
      return prev.botMessageId;
    }

    delete editPayload.parse_mode;
    editPayload.text = plainText.slice(0, 4000);
    const plainEditRes = await tgJsonCall("editMessageText", editPayload);
    if (plainEditRes.ok) {
      botResponses.set(`${chatId}:${prev.botMessageId}`, editPayload.text);
      return prev.botMessageId;
    }
  }

  const sendPayload = {
    chat_id: chatId,
    text: formatted,
    parse_mode: "HTML",
    link_preview_options: { is_disabled: false },
    reply_parameters: { message_id: userMessageId, allow_sending_without_reply: true }
  };
  if (opts.replyMarkup) sendPayload.reply_markup = opts.replyMarkup;
  if (businessConnectionId) sendPayload.business_connection_id = businessConnectionId;

  let res = await tgJsonCall("sendMessage", sendPayload);
  if (!res.ok) {
    delete sendPayload.parse_mode;
    sendPayload.text = plainText.slice(0, 4000);
    res = await tgJsonCall("sendMessage", sendPayload);
    if (!res.ok) {
      console.error("sendMessage error:", res.status, await res.text());
      return null;
    }
  }

  const data = await res.json().catch(() => null);
  const botMessageId = data?.result?.message_id || null;
  if (botMessageId) {
    replyMap.set(mapKey, { botMessageId, businessConnectionId });
    botResponses.set(`${chatId}:${botMessageId}`, plainText);

    if (withFeedback && !opts.replyMarkup) {
      await applyFeedbackMarkup(chatId, botMessageId, plainText, null, businessConnectionId);
    }
  }
  return botMessageId;
}

async function sendDocumentBuffer(chatId, buffer, filename, mimeType, caption, replyToMessageId, businessConnectionId) {
  const blob = new Blob([buffer], { type: mimeType || "application/octet-stream" });
  const fields = {
    chat_id: String(chatId),
    document: new File([blob], filename, { type: mimeType || "application/octet-stream" }),
    parse_mode: "HTML",
    reply_markup: JSON.stringify({
      inline_keyboard: [[{ text: "🌐 Open", url: OFFICIAL_URL }]]
    })
  };
  const cleanCaption = sanitizeTelegramHtml(caption || "").slice(0, 1000);
  if (cleanCaption) fields.caption = cleanCaption;
  if (replyToMessageId) fields.reply_to_message_id = String(replyToMessageId);
  if (businessConnectionId) fields.business_connection_id = String(businessConnectionId);

  const res = await tgFormCall("sendDocument", fields);
  if (!res.ok) {
    console.error("sendDocument error:", res.status, await res.text());
    return false;
  }
  return true;
}

async function sendPhotoBuffer(chatId, buffer, mimeType, caption, replyToMessageId, businessConnectionId) {
  const ext = (mimeType || "image/png").includes("jpeg") ? "jpg" : "png";
  const blob = new Blob([buffer], { type: mimeType || "image/png" });
  const fields = {
    chat_id: String(chatId),
    photo: new File([blob], `magic.${ext}`, { type: mimeType || "image/png" }),
    parse_mode: "HTML"
  };
  const cleanCaption = sanitizeTelegramHtml(caption || "").slice(0, 1000);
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

function buildSimplePdfBuffer(title, bodyText) {
  const sanitizePdf = (str) =>
    String(str || "")
      .replace(/[^\x20-\x7E\n]/g, " ")
      .replace(/\\/g, "\\\\")
      .replace(/\(/g, "\\(")
      .replace(/\)/g, "\\)");

  const lines = [sanitizePdf(title || "MAGIC SCRIPTS DOCUMENT"), "----------------------------------------"];
  for (const rl of String(bodyText || "").split(/\r?\n/)) {
    const clean = sanitizePdf(rl);
    if (!clean) { lines.push(""); continue; }
    for (let i = 0; i < clean.length; i += 85) lines.push(clean.slice(i, i + 85));
  }

  let stream = "BT\n/F1 11 Tf\n50 760 Td\n14 TL\n";
  for (const line of lines.slice(0, 48)) stream += `(${line}) Tj\nT*\n`;
  stream += "ET";

  const objects = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n",
    `4 0 obj\n<< /Length ${Buffer.byteLength(stream, "utf8")} >>\nstream\n${stream}\nendstream\nendobj\n`,
    "5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n"
  ];

  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, "utf8"));
    pdf += obj;
  }
  const xrefStart = Buffer.byteLength(pdf, "utf8");
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF`;
  return Buffer.from(pdf, "utf8");
}

function parseFileRequest(rawText) {
  const cmdMatch = rawText.match(/^\/file\s+([a-zA-Z0-9]+)\s+([\s\S]+)$/i);
  if (cmdMatch) {
    const ext = cmdMatch[1].toLowerCase();
    return { ext: ALLOWED_EXTS.has(ext) ? ext : "txt", prompt: cmdMatch[2].trim() };
  }
  const natMatch = rawText.match(/\b(file|script|code|document|pdf|txt|json|html|python|js)\b/i);
  if (natMatch && /\b(bana|banao|create|generate|make|likh|write|do|bhejo)\b/i.test(rawText)) {
    let ext = "txt";
    if (/\bpdf\b/i.test(rawText)) ext = "pdf";
    else if (/\b(python|\.py)\b/i.test(rawText)) ext = "py";
    else if (/\b(javascript|node|\.js)\b/i.test(rawText)) ext = "js";
    else if (/\bhtml\b/i.test(rawText)) ext = "html";
    else if (/\bcss\b/i.test(rawText)) ext = "css";
    else if (/\bjson\b/i.test(rawText)) ext = "json";
    else if (/\b(markdown|\.md)\b/i.test(rawText)) ext = "md";
    else if (/\bcsv\b/i.test(rawText)) ext = "csv";
    return { ext, prompt: rawText };
  }
  return null;
}

async function generateFileContent(ext, prompt) {
  const instruction =
    ext === "pdf"
      ? "Write a clear, structured document/report in plain text without markdown fences."
      : `Write clean, complete, ready-to-use .${ext} file content. Output ONLY raw file content without markdown code fences.`;

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(TEXT_MODEL)}:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      system_instruction: { parts: [{ text: instruction }] },
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0.4, maxOutputTokens: 2000 }
    }),
    signal: AbortSignal.timeout(20000)
  });
  if (!res.ok) throw new Error(`File Gen API ${res.status}`);
  const data = await res.json();
  return (data?.candidates?.[0]?.content?.parts?.[0]?.text || "")
    .replace(/^```[a-zA-Z0-9_-]*\n?/i, "")
    .replace(/\n?```$/i, "")
    .trim() || "Empty file.";
}

async function askGeminiMultimodal({ chatId, prompt, from, media, isEdited }) {
  const fullName = getFullName(from);
  const userMention = mentionHtml(from);
  const thinkMode = thinkPref.get(chatId) || "med";
  const history = chatHistory.get(chatId) || [];

  const contents = history.map(h => ({
    role: h.role === "assistant" ? "model" : "user",
    parts: [{ text: h.text }]
  }));

  const parts = [];
  if (media?.buffer) {
    parts.push({ inlineData: { mimeType: media.mimeType, data: media.buffer.toString("base64") } });
  }
  parts.push({ text: isEdited ? `[User edited their message] ${prompt}` : prompt });
  contents.push({ role: "user", parts });

  const depthHint =
    thinkMode === "high"
      ? "Think deeply, verify edge cases, structure clearly, and give high-precision answers."
      : thinkMode === "low"
        ? "Be ultra-concise and direct."
        : "Balance clarity, accuracy, and speed.";

  const systemInstruction = [
    "You are MAGIC SCRIPTS AI BOT, a highly intelligent Telegram assistant.",
    depthHint,
    `User full name: "${fullName}". Mention tag if greeting or addressing: ${userMention}.`,
    "Reply in the exact same language the user uses (Roman Urdu, Urdu, English, Hindi, Arabic, etc.).",
    "Use natural, helpful emojis where appropriate.",
    `Format responses using Telegram HTML tags: <b>bold</b>, <i>italic</i>, <u>underline</u>, <s>strike</s>, <tg-spoiler>spoiler</tg-spoiler>, <code>mono</code>, <pre>code block</pre>, <blockquote>quote</blockquote>, and clickable links like <a href="${OFFICIAL_URL}">Open</a>.`,
    `IDENTITY & OFFICIAL INFO: Created by Magic Scripts company; owner is Ahmad Bhai. Official link: <a href="${OFFICIAL_URL}">Open</a>. Official contact: @AhmadBhai1 and @Magic_Scripts.`,
    "When given a photo, analyze it accurately. When given a voice note or audio, listen and reply helpfully."
  ].join(" ");

  const maxTokens = thinkMode === "high" ? 1200 : thinkMode === "low" ? 450 : 800;
  const temperature = thinkMode === "high" ? 0.55 : 0.7;

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(TEXT_MODEL)}:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      system_instruction: { parts: [{ text: systemInstruction }] },
      contents,
      generationConfig: { temperature, maxOutputTokens: maxTokens }
    }),
    signal: AbortSignal.timeout(18000)
  });

  if (!res.ok) throw new Error(`Text API ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  const reply = (data?.candidates?.[0]?.content?.parts?.[0]?.text || "").trim();
  if (reply) {
    pushHistory(chatId, "user", prompt);
    pushHistory(chatId, "assistant", reply);
  }
  return reply || `Sorry ${userMention}, please try again. 🙏`;
}

async function generateOrEditImage(prompt, sourceImage, fullName) {
  const parts = [];
  if (sourceImage) {
    parts.push({ inlineData: { mimeType: sourceImage.mimeType, data: sourceImage.buffer.toString("base64") } });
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

  if (res.status === 429) {
    return { ok: false, text: `⚠️ Image quota limit reached (429), <b>${escapeHtml(fullName)}</b>. Check billing or try again later.` };
  }
  if (!res.ok) {
    return { ok: false, text: `❌ Image API ${res.status}: ${escapeHtml((await res.text()).slice(0, 180))}` };
  }

  const data = await res.json();
  const outParts = data?.candidates?.[0]?.content?.parts || [];
  let imagePart = null;
  let noteText = "";
  for (const p of outParts) {
    if (p.inlineData?.data && !imagePart) imagePart = p.inlineData;
    if (p.text) noteText += p.text + " ";
  }
  if (!imagePart) return { ok: false, text: `⚠️ Image generation unavailable right now.` };

  return {
    ok: true,
    buffer: Buffer.from(imagePart.data, "base64"),
    mimeType: imagePart.mimeType || "image/png",
    caption: noteText.trim() || `✨ <b>MAGIC SCRIPTS AI BOT</b> — ${escapeHtml(fullName)}`
  };
}

async function synthesizeVoice(text) {
  const spoken = stripToPlainText(text).slice(0, 600);
  if (!spoken) return null;

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(TTS_MODEL)}:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: spoken }] }],
      generationConfig: {
        responseModalities: ["AUDIO"],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: "Aoede" } } }
      }
    }),
    signal: AbortSignal.timeout(20000)
  });

  if (!res.ok) return null;
  const data = await res.json();
  const audioPart = data?.candidates?.[0]?.content?.parts?.find(p => p.inlineData?.data)?.inlineData;
  if (!audioPart?.data) return null;

  return { buffer: Buffer.from(audioPart.data, "base64"), mimeType: audioPart.mimeType || "audio/ogg" };
}

export default async function handler(req, res) {
  if (req.method === "GET") {
    return res.status(200).json({ ok: true, bot: "MAGIC SCRIPTS AI BOT", model: TEXT_MODEL, imageModel: IMAGE_MODEL, ttsModel: TTS_MODEL });
  }
  if (req.method !== "POST") return res.status(405).json({ ok: false });
  if (!BOT_TOKEN || !GEMINI_API_KEY) return res.status(200).json({ ok: false });

  try {
    const update = typeof req.body === "string" ? JSON.parse(req.body) : req.body;

    if (update?.callback_query) {
      const cb = update.callback_query;
      const chatId = cb.message?.chat?.id;
      const msgId = cb.message?.message_id;
      const data = String(cb.data || "");
      const bizId = cb.message?.business_connection_id || null;

      if (data.startsWith("fb:")) {
        const [, vote, targetId] = data.split(":");
        const idNum = Number(targetId || msgId);
        if (chatId && idNum) {
          feedbackStore.set(`${chatId}:${idNum}`, vote);
          const storedText = botResponses.get(`${chatId}:${idNum}`) || stripToPlainText(cb.message?.text || "");
          await applyFeedbackMarkup(chatId, idNum, storedText, vote, bizId);
        }
        await answerCallback(cb.id, vote === "up" ? "Thanks for the feedback" : "Noted, will improve");
        return res.status(200).json({ ok: true });
      }

      if (data.startsWith("cp:")) {
        const [, targetId] = data.split(":");
        const idNum = Number(targetId || msgId);
        const rawSource = botResponses.get(`${chatId}:${idNum}`) || stripToPlainText(cb.message?.text || "");
        if (chatId && rawSource) {
          await tgJsonCall("sendMessage", {
            chat_id: chatId,
            text: `📋 <b>Tap to copy:</b>\n<code>${escapeHtml(rawSource.slice(0, 3900))}</code>`,
            parse_mode: "HTML",
            reply_parameters: { message_id: idNum, allow_sending_without_reply: true },
            ...(bizId ? { business_connection_id: bizId } : {})
          });
          await answerCallback(cb.id, "Copy box sent below");
        } else {
          await answerCallback(cb.id, "Long-press message to copy", true);
        }
        return res.status(200).json({ ok: true });
      }

      if (data === "tip:img" && chatId) {
        await answerCallback(cb.id, "Send /img <prompt>");
        await tgJsonCall("sendMessage", { chat_id: chatId, text: "🎨 Example: <code>/img neon magic logo</code>", parse_mode: "HTML" });
        return res.status(200).json({ ok: true });
      }

      if (data === "tip:file" && chatId) {
        await answerCallback(cb.id, "Send /file <ext> <prompt>");
        await tgJsonCall("sendMessage", { chat_id: chatId, text: "📄 Example: <code>/file pdf project summary</code>", parse_mode: "HTML" });
        return res.status(200).json({ ok: true });
      }

      if (data.startsWith("think:") && chatId) {
        const mode = data.split(":")[1];
        thinkPref.set(chatId, mode);
        await answerCallback(cb.id, `Thinking: ${mode.toUpperCase()}`);
        return res.status(200).json({ ok: true });
      }

      if (data === "voice:toggle" && chatId) {
        const next = voicePref.get(chatId) === false;
        voicePref.set(chatId, next);
        await answerCallback(cb.id, `Voice replies: ${next ? "ON" : "OFF"}`);
        return res.status(200).json({ ok: true });
      }

      await answerCallback(cb.id, "OK");
      return res.status(200).json({ ok: true });
    }

    const isEdited = Boolean(update?.edited_message || update?.edited_business_message);
    const msg = update?.message || update?.edited_message || update?.business_message || update?.edited_business_message;
    if (!msg || msg.from?.is_bot) return res.status(200).json({ ok: true });

    const dedupeKey = `${update.update_id}:${msg.edit_date || 0}`;
    if (isDuplicateUpdate(dedupeKey)) return res.status(200).json({ ok: true, dedup: true });

    const chatId = msg.chat?.id;
    const messageId = msg.message_id;
    const businessConnectionId = msg.business_connection_id || null;
    const fullName = getFullName(msg.from);
    const userMention = mentionHtml(msg.from);
    const rawText = (msg.text || msg.caption || "").trim();
    if (!chatId) return res.status(200).json({ ok: true });

    if (rawText === "/start") {
      await sendChatAction(chatId, "typing", businessConnectionId);
      await sendOrEditHtml(
        chatId,
        messageId,
        `✨ Welcome ${userMention}! 🪄\n\n<blockquote>I am <b>MAGIC SCRIPTS AI BOT</b>.</blockquote>\n🌐 Site: <a href="${OFFICIAL_URL}">Open</a>\n💬 Contact: @AhmadBhai1 | @Magic_Scripts\nType /help for commands.`,
        businessConnectionId,
        isEdited,
        { withFeedback: false, replyMarkup: buildHomeKeyboard() }
      );
      return res.status(200).json({ ok: true });
    }

    if (rawText === "/help") {
      await sendOrEditHtml(
        chatId,
        messageId,
        `🛠️ <b>Commands</b>\n• /file &lt;ext&gt; &lt;prompt&gt; — Create .txt, .pdf, .py, .js, .html, .json 📄\n• /img &lt;prompt&gt; — Generate image 🎨\n• /edit &lt;prompt&gt; — Edit photo ✂️\n• /think low|med|high — Reasoning depth 🧠\n• /voice on|off — Auto voice replies 🎙️\n• /clear — Reset memory 🧹`,
        businessConnectionId,
        isEdited,
        { withFeedback: false, replyMarkup: buildHomeKeyboard() }
      );
      return res.status(200).json({ ok: true });
    }

    if (/^\/think\s+(low|med|high)$/i.test(rawText)) {
      const mode = rawText.split(/\s+/)[1].toLowerCase();
      thinkPref.set(chatId, mode);
      await sendOrEditHtml(chatId, messageId, `🧠 Thinking mode set to <b>${mode.toUpperCase()}</b>, ${userMention}.`, businessConnectionId, isEdited);
      return res.status(200).json({ ok: true });
    }

    if (rawText === "/clear") {
      chatHistory.delete(chatId);
      await sendOrEditHtml(chatId, messageId, `🧹 Chat memory cleared, ${userMention}.`, businessConnectionId, isEdited);
      return res.status(200).json({ ok: true });
    }

    if (/^\/voice\s+(on|off)$/i.test(rawText)) {
      const enabled = /on$/i.test(rawText);
      voicePref.set(chatId, enabled);
      await sendOrEditHtml(chatId, messageId, `🎙️ Voice replies <b>${enabled ? "ON" : "OFF"}</b>, ${userMention}.`, businessConnectionId, isEdited);
      return res.status(200).json({ ok: true });
    }

    const fileReq = parseFileRequest(rawText);
    if (fileReq) {
      await sendChatAction(chatId, "upload_document", businessConnectionId);
      const content = await generateFileContent(fileReq.ext, fileReq.prompt);
      const baseName = `magic_scripts_${Date.now()}`;
      if (fileReq.ext === "pdf") {
        const pdfBuf = buildSimplePdfBuffer("MAGIC SCRIPTS AI BOT", content);
        await sendDocumentBuffer(chatId, pdfBuf, `${baseName}.pdf`, "application/pdf", `📄 Ready ${userMention}: <code>${baseName}.pdf</code>`, messageId, businessConnectionId);
      } else {
        await sendDocumentBuffer(chatId, Buffer.from(content, "utf8"), `${baseName}.${fileReq.ext}`, "text/plain", `📁 Ready ${userMention}: <code>${baseName}.${fileReq.ext}</code>`, messageId, businessConnectionId);
      }
      return res.status(200).json({ ok: true });
    }

    const replyPhoto = msg.reply_to_message?.photo;
    const currentPhoto = msg.photo;
    const editMatch = rawText.match(/^\/edit(?:\s+(.*))?$/i);
    if (editMatch && (currentPhoto || replyPhoto)) {
      await sendChatAction(chatId, "upload_photo", businessConnectionId);
      const photoArr = currentPhoto || replyPhoto;
      const fileData = await downloadTelegramFile(photoArr[photoArr.length - 1].file_id, "image/jpeg");
      if (fileData) {
        const out = await generateOrEditImage((editMatch[1] || "Enhance this image").trim(), fileData, fullName);
        if (out.ok) await sendPhotoBuffer(chatId, out.buffer, out.mimeType, out.caption, messageId, businessConnectionId);
        else await sendOrEditHtml(chatId, messageId, out.text, businessConnectionId, isEdited);
        return res.status(200).json({ ok: true });
      }
    }

    const imgMatch = rawText.match(/^\/img(?:\s+(.*))?$/i);
    const naturalImg = /^(generate|create|draw|make)\s+(an?\s+)?(image|photo|picture|logo|pic|tasveer)\b/i.test(rawText);
    if (imgMatch || naturalImg) {
      const prompt = (imgMatch ? imgMatch[1] : rawText).trim();
      if (!prompt) {
        await sendOrEditHtml(chatId, messageId, `🎨 Example: <code>/img neon magic logo</code>`, businessConnectionId, isEdited);
        return res.status(200).json({ ok: true });
      }
      await sendChatAction(chatId, "upload_photo", businessConnectionId);
      const out = await generateOrEditImage(prompt, null, fullName);
      if (out.ok) await sendPhotoBuffer(chatId, out.buffer, out.mimeType, out.caption, messageId, businessConnectionId);
      else await sendOrEditHtml(chatId, messageId, out.text, businessConnectionId, isEdited);
      return res.status(200).json({ ok: true });
    }

    const audioObj = msg.voice || msg.audio;
    if (audioObj) {
      await sendChatAction(chatId, "record_voice", businessConnectionId);
      const audioFile = await downloadTelegramFile(audioObj.file_id, audioObj.mime_type || "audio/ogg");
      if (audioFile) {
        const reply = await askGeminiMultimodal({
          chatId,
          prompt: rawText || "Listen to this voice message, understand it, and reply directly.",
          from: msg.from,
          media: audioFile,
          isEdited
        });
        await sendOrEditHtml(chatId, messageId, reply, businessConnectionId, isEdited);
        if (voicePref.get(chatId) !== false) {
          await sendChatAction(chatId, "upload_voice", businessConnectionId);
          const voiceOut = await synthesizeVoice(reply);
          if (voiceOut) await sendVoiceBuffer(chatId, voiceOut.buffer, voiceOut.mimeType, messageId, businessConnectionId);
        }
        return res.status(200).json({ ok: true });
      }
    }

    if (currentPhoto?.length) {
      await sendChatAction(chatId, "typing", businessConnectionId);
      const imgFile = await downloadTelegramFile(currentPhoto[currentPhoto.length - 1].file_id, "image/jpeg");
      if (imgFile) {
        const reply = await askGeminiMultimodal({
          chatId,
          prompt: rawText || "Analyze this image clearly and explain what is in it.",
          from: msg.from,
          media: imgFile,
          isEdited
        });
        await sendOrEditHtml(chatId, messageId, reply, businessConnectionId, isEdited);
        return res.status(200).json({ ok: true });
      }
    }

    if (!rawText) return res.status(200).json({ ok: true });
    const wantsVoice = voicePref.get(chatId) === true || /\b(voice|audio)\s*(reply|mein bolo|bhejo)\b/i.test(rawText);
    await sendChatAction(chatId, wantsVoice ? "record_voice" : "typing", businessConnectionId);

    const reply = await askGeminiMultimodal({ chatId, prompt: rawText, from: msg.from, media: null, isEdited });
    await sendOrEditHtml(chatId, messageId, reply, businessConnectionId, isEdited);

    if (wantsVoice) {
      await sendChatAction(chatId, "upload_voice", businessConnectionId);
      const voiceOut = await synthesizeVoice(reply);
      if (voiceOut) await sendVoiceBuffer(chatId, voiceOut.buffer, voiceOut.mimeType, messageId, businessConnectionId);
    }

    return res.status(200).json({ ok: true });
  } catch (err) {
    console.error("Webhook error:", err);
    return res.status(200).json({ ok: true });
  }
}
