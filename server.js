const USER_SESSIONS = new Map();
const MAX_HISTORY_MESSAGES = 8; // आखिरी 4 user + 4 assistant मैसेज
const SESSION_TIMEOUT_MS = 2 * 60 * 60 * 1000; // 2 घंटे बाद नया सेशन
const SMALL_FALLBACK_TEXT = `Maaf karna, abhi jawab taiyar nahi ho paya. Kripya thodi der baad dobara poochein.`;

function isFreshGreeting(text) {
    const cleaned = String(text || '')
        .toLowerCase()
        .replace(/[^a-z\s]/g, ' ')
        .trim();
    if (!cleaned) return false;

    const greetings = ['hi', 'hii', 'hiii', 'hello', 'hey', 'heyy', 'namaste', 'start', 'restart', 'new chat'];
    const words = cleaned.split(/\s+/);

    return words.length <= 2 && words.every((w) => greetings.includes(w));
}

function getActiveSessionMessages(senderId, incomingText) {
    const now = Date.now();
    const existing = USER_SESSIONS.get(senderId);
    const expired = existing && (now - existing.lastActiveAt > SESSION_TIMEOUT_MS);
    const freshStart = isFreshGreeting(incomingText);

    if (!existing || expired || freshStart) {
        const freshSession = {
            messages: [],
            lastActiveAt: now
        };
        USER_SESSIONS.set(senderId, freshSession);
        return freshSession.messages;
    }

    existing.lastActiveAt = now;
    return existing.messages;
}

function appendToSession(senderId, role, content) {
    if (!senderId || !content) return;
    const session = USER_SESSIONS.get(senderId) || {
        messages: [],
        lastActiveAt: Date.now()
    };
    session.messages.push({
        role,
        content: String(content).trim()
    });
    if (session.messages.length > MAX_HISTORY_MESSAGES) {
        session.messages = session.messages.slice(-MAX_HISTORY_MESSAGES);
    }
    session.lastActiveAt = Date.now();
    USER_SESSIONS.set(senderId, session);
}

// Groq / AI se smart reply lene ka function (FAQ context + session history ke saath)
async function askGrokAi(userText, historyMessages = [], isNewChat = false) {
    if (!GROK_API_KEY || !GROK_API_URL || !GROK_MODEL) {
        return null;
    }

    const faqContext = Array.isArray(FAQ_DATA) && FAQ_DATA.length > 0
        ? JSON.stringify(FAQ_DATA)
        : '[]';

    const systemPrompt = [
        `You are a helpful, polite customer support AI assistant for "${STORE_NAME}" on Instagram DM.`,
        `Here is the official store data and policies in JSON format:`,
        faqContext,
        `Instructions:`,
        `1. Understand the user's message naturally (including typos, Hindi, Hinglish, or English) and reply in the same language/style.`,
        `2. Keep track of the ongoing conversation so you do not repeat yourself or lose context.`,
        `3. ${isNewChat ? 'This is a fresh chat start; give a brief, warm greeting and ask how you can help.' : 'Do not repeat a welcome message in the middle of an ongoing conversation.'}`,
        `4. If something is outside the store data, answer politely without inventing false policy details.`
    ].join('\n');

    const safeHistory = Array.isArray(historyMessages)
        ? historyMessages
            .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && m.content)
            .slice(-MAX_HISTORY_MESSAGES)
        : [];

    const payloadMessages = [
        { role: 'system', content: systemPrompt },
        ...safeHistory,
        { role: 'user', content: String(userText || '').trim() }
    ];

    try {
        const response = await axios.post(
            GROK_API_URL,
            {
                model: GROK_MODEL,
                messages: payloadMessages,
                temperature: 0.4,
                max_tokens: 250
            },
            {
                headers: {
                    Authorization: `Bearer ${GROK_API_KEY}`,
                    'Content-Type': 'application/json'
                },
                timeout: 15000
            }
        );

        const aiText =
            response &&
            response.data &&
            Array.isArray(response.data.choices) &&
            response.data.choices[0] &&
            response.data.choices[0].message &&
            response.data.choices[0].message.content;

        return aiText ? String(aiText).trim() : null;
    } catch (err) {
        console.error('Grok AI error:', err.response ? err.response.data : err.message);
        return null;
    }
}

async function getSmartReply(userText, senderId = null) {
    const cleanText = String(userText || '').trim();
    const isNewChat = isFreshGreeting(cleanText);
    const historyBeforeTurn = senderId ? [...getActiveSessionMessages(senderId, cleanText)] : [];

    const aiAnswer = await askGrokAi(cleanText, historyBeforeTurn, isNewChat);
    if (aiAnswer) {
        console.log('Reply Source: GROK_AI');
        if (senderId) {
            appendToSession(senderId, 'user', cleanText);
            appendToSession(senderId, 'assistant', aiAnswer);
        }
        return aiAnswer;
    }

    console.log('Reply Source: SAFE_FALLBACK');
    return SMALL_FALLBACK_TEXT;
}
