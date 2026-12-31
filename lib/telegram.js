function getTelegramCredentials(type = "PRICE") {
  const tokenLegacy = process.env.TELEGRAM_BOT_TOKEN;
  const chatLegacy = process.env.TELEGRAM_CHAT_ID;

  const tokenPrice = process.env.TELEGRAM_BOT_TOKEN_PRICE || tokenLegacy;
  const chatPrice = process.env.TELEGRAM_CHAT_ID_PRICE || chatLegacy;

  let token = tokenPrice;
  let chat = chatPrice;

  if (type === "SETUP") {
    token = process.env.TELEGRAM_BOT_TOKEN_SETUP || tokenPrice;
    chat = process.env.TELEGRAM_CHAT_ID_SETUP || chatPrice;
  } else if (type === "PRIORITY") {
    token = process.env.TELEGRAM_BOT_TOKEN_PRIORITY || tokenPrice;
    chat = process.env.TELEGRAM_CHAT_ID_PRIORITY || chatPrice;
  }

  return {
    token,
    chat,
    fallbackToken: tokenPrice,
    fallbackChat: chatPrice,
  };
}

export function telegramConfigured() {
  const creds = getTelegramCredentials();
  return Boolean(creds.token || creds.fallbackToken || process.env.TELEGRAM_BOT_TOKEN_SETUP || process.env.TELEGRAM_BOT_TOKEN_PRIORITY);
}

const g = globalThis;
if (!g._tsTelegramRecent) g._tsTelegramRecent = new Map();

export async function sendTelegram(text, type = "PRICE", photoUrl = null) {
  const creds = getTelegramCredentials(type);
  let token = creds.token;
  let chat = creds.chat;

  if (!token || !chat) {
    token = creds.fallbackToken;
    chat = creds.fallbackChat;
  }

  if (!token || !chat) return false;

  // Global Deduplication: Suppress identical text to the same chat within 5 seconds
  const dedupKey = `${chat}:${text}`;
  const now = Date.now();
  const lastTime = g._tsTelegramRecent.get(dedupKey);
  if (lastTime && now - lastTime < 5000) {
    return true; // Already dispatched within 5s
  }
  g._tsTelegramRecent.set(dedupKey, now);
  if (g._tsTelegramRecent.size > 200) {
    for (const [k, t] of g._tsTelegramRecent.entries()) {
      if (now - t > 30000) g._tsTelegramRecent.delete(k);
    }
  }

  const endpoint = photoUrl ? "sendPhoto" : "sendMessage";
  const maxLen = photoUrl ? 1000 : 4000;
  const safeText = String(text ?? "").length > maxLen ? `${String(text).slice(0, maxLen - 3)}...` : String(text ?? "");
  const makeBody = (targetChat) => (photoUrl 
    ? JSON.stringify({ chat_id: targetChat, caption: safeText, parse_mode: "HTML", photo: photoUrl })
    : JSON.stringify({ chat_id: targetChat, text: safeText, parse_mode: "HTML" }));

  const postOnce = async (tok, targetChat) => {
    const res = await fetch(`https://api.telegram.org/bot${tok}/${endpoint}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: makeBody(targetChat),
      signal: AbortSignal.timeout(10_000),
    });
    const data = await res.json().catch(() => ({ ok: false, description: `HTTP ${res.status}` }));
    return { status: res.status, data };
  };

  const retryDelays = [600, 1500];
  let lastErr = null;
  let lastData = null;

  for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
    try {
      const { status, data } = await postOnce(token, chat);
      if (data?.ok) return true;
      lastData = data;
      const isTransientHttp = status === 429 || status >= 500;
      if (!isTransientHttp || attempt === retryDelays.length) break;
      const retryAfterMs = data?.parameters?.retry_after ? Math.min(5000, Number(data.parameters.retry_after) * 1000) : retryDelays[attempt];
      await new Promise((r) => setTimeout(r, retryAfterMs));
    } catch (err) {
      lastErr = err;
      if (attempt === retryDelays.length) break;
      await new Promise((r) => setTimeout(r, retryDelays[attempt]));
    }
  }

  // Fallback to primary channel if a different channel/bot failed
  if (creds.fallbackToken && creds.fallbackChat && (token !== creds.fallbackToken || chat !== creds.fallbackChat)) {
    try {
      if (!g._tsWarnedFallback) {
        console.warn(`[telegram] Channel (${chat}) failed (${lastErr?.message || lastData?.description || "error"}). Resiliently falling back to primary alert channel.`);
        g._tsWarnedFallback = true;
      }
      const { data: fbData } = await postOnce(creds.fallbackToken, creds.fallbackChat);
      if (fbData?.ok) return true;
      lastData = fbData;
    } catch (fbErr) {
      console.error(`[telegram] Fallback channel fetch error (${type}):`, fbErr.message);
      lastErr = fbErr;
    }
  }

  // Allow immediate re-dispatch on failure instead of swallowing it under the 5s dedup window
  if (g._tsTelegramRecent.get(dedupKey) === now) g._tsTelegramRecent.delete(dedupKey);
  if (lastErr) console.error(`[telegram] error (${type}):`, lastErr.message);
  else console.error(`[telegram] send failed (${type}):`, lastData?.description || "unknown error");
  return false;
}
