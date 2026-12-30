const express = require('express');
const bodyParser = require('body-parser');
const axios = require('axios');
const path = require('path');
const fs = require('fs');

let config = {};
try {
    config = require('./config');
} catch (err) {
    console.warn('config.js not found or optional, using environment/defaults.');
}

const app = express();
app.use(bodyParser.json());

// Cross-origin requests ke liye CORS headers
app.use((req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-admin-key');
    if (req.method === 'OPTIONS') {
        return res.sendStatus(200);
    }
    return next();
});

const PORT = process.env.PORT || 10000;
const STORE_NAME = (config.storeName || process.env.STORE_NAME || 'Pinki Latest Fashions').trim();
const PAGE_ACCESS_TOKEN = (
    process.env.INSTAGRAM_ACCESS_TOKEN ||
    process.env.PAGE_ACCESS_TOKEN ||
    config.pageAccessToken ||
    ''
).trim();

const ADMIN_KEY = (process.env.ADMIN_KEY || '').trim();

// Groq / Grok AI settings (Dono GROQ_ aur GROK_ env names support honge)
const GROK_API_KEY = (
    process.env.GROQ_API_KEY ||
    process.env.GROK_API_KEY ||
    config.groqApiKey ||
    config.grokApiKey ||
    ''
).trim();

const GROK_API_URL = (
    process.env.GROQ_API_URL ||
    process.env.GROK_API_URL ||
    config.groqApiUrl ||
    config.grokApiUrl ||
    'https://api.groq.com/openai/v1/chat/completions'
).trim();

const GROK_MODEL = (
    process.env.GROQ_MODEL ||
    process.env.GROK_MODEL ||
    config.groqModel ||
    config.grokModel ||
    'llama-3.3-70b-versatile'
).trim();

// GitHub repo aur token (Render Environment se aayega)
const GITHUB_TOKEN = (process.env.GITHUB_TOKEN || '').trim();
const GITHUB_REPO = (process.env.GITHUB_REPO || 'satyamkumarchaurasia62-crypto/Instagram-ai-bot').trim();
const GITHUB_BRANCH = (process.env.GITHUB_BRANCH || 'main').trim();
const GITHUB_REELS_PATH = (process.env.GITHUB_REELS_PATH || 'reels-data.json').trim();
const GITHUB_USERS_PATH = (process.env.GITHUB_USERS_PATH || 'users-history.json').trim();
const GITHUB_FAQ_PATH = (process.env.GITHUB_FAQ_PATH || 'faq.json').trim();

const ENV_INSTAGRAM_ACCOUNT_ID = (
    process.env.INSTAGRAM_ACCOUNT_ID ||
    process.env.IG_BUSINESS_ID ||
    config.instagramAccountId ||
    ''
).trim();

const KEYWORD_COUPONS = {
    'COUPON': 'PINKI20',
    'OFFER': 'PINKI20',
    'DM': 'PINKI10',
    'PRICE': 'PINKI10'
};

let SAVED_REELS = [];
let USER_COMMENTS = [];
let FAQ_DATA = [];

const USER_SESSIONS = new Map();
const MAX_HISTORY_MESSAGES = 8; // Aakhiri 4 user + 4 assistant messages
const SESSION_TIMEOUT_MS = 2 * 60 * 60 * 1000; // 2 ghante baad naya session
const SMALL_FALLBACK_TEXT = `Maaf karna, abhi jawab taiyar nahi ho paya. Kripya thodi der baad dobara poochein.`;

const REELS_DATA_PATH = path.join(__dirname, 'reels-data.json');
const USERS_HISTORY_PATH = path.join(__dirname, 'users-history.json');
const FAQ_DATA_PATH = path.join(__dirname, 'faq.json');

function applyReelsToMemory(reelsList) {
    SAVED_REELS = Array.isArray(reelsList) ? reelsList : [];
    for (const item of SAVED_REELS) {
        if (item && item.keyword && item.couponCode) {
            KEYWORD_COUPONS[String(item.keyword).trim().toUpperCase()] = String(item.couponCode).trim();
        }
    }
}

function getGitHubHeaders() {
    return {
        Authorization: `Bearer ${GITHUB_TOKEN}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28'
    };
}

function normalizeRepoPath(filePath) {
    return String(filePath || '').trim().replace(/^\/+/, '');
}

// GitHub file se JSON array padhna
async function readJsonFromGitHub(filePathInRepo) {
    const cleanPath = normalizeRepoPath(filePathInRepo);
    if (!GITHUB_TOKEN || !GITHUB_REPO || !cleanPath) {
        return { ok: false, data: null, reason: 'GITHUB_TOKEN, GITHUB_REPO or path missing' };
    }

    const apiUrl = `https://api.github.com/repos/${GITHUB_REPO}/contents/${cleanPath}`;
    try {
        const res = await axios.get(apiUrl, {
            params: { ref: GITHUB_BRANCH, t: Date.now() },
            headers: getGitHubHeaders()
        });

        const base64Content = (res.data && res.data.content) ? res.data.content.replace(/\n/g, '') : '';
        if (!base64Content) {
            return { ok: true, data: [] };
        }

        const decodedText = Buffer.from(base64Content, 'base64').toString('utf8');
        const parsed = JSON.parse(decodedText);
        return { ok: true, data: parsed };
    } catch (err) {
        if (err.response && err.response.status === 404) {
            return { ok: true, data: [] };
        }
        return {
            ok: false,
            data: null,
            reason: err.response ? JSON.stringify(err.response.data) : err.message
        };
    }
}

// GitHub ki kisi bhi file mein data write/update karna
async function saveJsonToGitHub(filePathInRepo, dataObject, commitMessage) {
    const cleanPath = normalizeRepoPath(filePathInRepo);
    if (!GITHUB_TOKEN || !GITHUB_REPO || !cleanPath) {
        return { saved: false, reason: 'GITHUB_TOKEN, GITHUB_REPO or path missing' };
    }

    const apiUrl = `https://api.github.com/repos/${GITHUB_REPO}/contents/${cleanPath}`;
    const headers = getGitHubHeaders();

    let existingSha = null;
    try {
        const getRes = await axios.get(apiUrl, {
            params: { ref: GITHUB_BRANCH, t: Date.now() },
            headers
        });
        existingSha = getRes.data && getRes.data.sha ? getRes.data.sha : null;
    } catch (getErr) {
        if (!getErr.response || getErr.response.status !== 404) {
            throw getErr;
        }
    }

    const contentBase64 = Buffer.from(JSON.stringify(dataObject, null, 2), 'utf8').toString('base64');

    const putPayload = {
        message: commitMessage,
        content: contentBase64,
        branch: GITHUB_BRANCH,
        ...(existingSha ? { sha: existingSha } : {})
    };

    const putRes = await axios.put(apiUrl, putPayload, { headers });
    return {
        saved: true,
        filePath: cleanPath,
        commitSha: putRes.data && putRes.data.commit ? putRes.data.commit.sha : null
    };
}

// Kisi specific file se array uthana (pehle GitHub, phir local fallback)
async function loadArrayFromTargetFile(targetFile, fallbackArray = []) {
    const cleanFile = normalizeRepoPath(targetFile || GITHUB_REELS_PATH);
    const ghRes = await readJsonFromGitHub(cleanFile);
    if (ghRes.ok && Array.isArray(ghRes.data)) {
        return ghRes.data;
    }

    const localPath = path.join(__dirname, cleanFile);
    if (fs.existsSync(localPath)) {
        try {
            const raw = fs.readFileSync(localPath, 'utf8');
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed)) return parsed;
        } catch (e) {
            console.warn(`Local read warning (${cleanFile}):`, e.message);
        }
    }

    return Array.isArray(fallbackArray) ? [...fallbackArray] : [];
}

// Kisi specific file mein seedha GitHub (aur local) mein write karna
async function writeArrayToTargetFile(targetFile, dataArray, commitMessage) {
    const cleanFile = normalizeRepoPath(targetFile || GITHUB_REELS_PATH);
    const localPath = path.join(__dirname, cleanFile);

    try {
        fs.mkdirSync(path.dirname(localPath), { recursive: true });
        fs.writeFileSync(localPath, JSON.stringify(dataArray, null, 2));
    } catch (localErr) {
        console.warn(`Local write warning (${cleanFile}):`, localErr.message);
    }

    return await saveJsonToGitHub(cleanFile, dataArray, commitMessage);
}

async function syncFromGitHub() {
    const reelsData = await loadArrayFromTargetFile(GITHUB_REELS_PATH, []);
    applyReelsToMemory(reelsData);
    try {
        fs.writeFileSync(REELS_DATA_PATH, JSON.stringify(SAVED_REELS, null, 2));
    } catch (e) {
        console.warn('Local reels file write warning:', e.message);
    }

    const usersData = await loadArrayFromTargetFile(GITHUB_USERS_PATH, []);
    USER_COMMENTS = usersData;
    try {
        fs.writeFileSync(USERS_HISTORY_PATH, JSON.stringify(USER_COMMENTS, null, 2));
    } catch (e) {
        console.warn('Local users file write warning:', e.message);
    }

    const faqData = await loadArrayFromTargetFile(GITHUB_FAQ_PATH, []);
    FAQ_DATA = faqData;
    try {
        fs.writeFileSync(FAQ_DATA_PATH, JSON.stringify(FAQ_DATA, null, 2));
    } catch (e) {
        console.warn('Local faq file write warning:', e.message);
    }

    return {
        reelsLoaded: SAVED_REELS.length,
        usersLoaded: USER_COMMENTS.length,
        faqsLoaded: FAQ_DATA.length
    };
}

function isFreshGreeting(text) {
    const cleaned = String(text || '')
        .toLowerCase()
        .replace(/[^a-z\s]/g, ' ')
        .trim();
    if (!cleaned) return false;

    const greetings = ['hi', 'hii', 'hiii', 'hello', 'hey', 'heyy', 'hlw', 'namaste', 'start', 'restart', 'new chat'];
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

// Instagram voice note ko Groq Whisper se text mein convert karna
async function transcribeInstagramAudio(audioUrl) {
    if (!GROK_API_KEY || !audioUrl) return null;

    try {
        console.log('[AUDIO DOWNLOADING]', audioUrl.slice(0, 80));
        const audioRes = await axios.get(audioUrl, {
            responseType: 'arraybuffer',
            timeout: 15000
        });

        const contentType = (audioRes.headers['content-type'] || 'audio/mp4').split(';')[0].trim();
        let ext = 'mp4';
        if (contentType.includes('ogg')) ext = 'ogg';
        else if (contentType.includes('mpeg') || contentType.includes('mp3')) ext = 'mp3';
        else if (contentType.includes('wav')) ext = 'wav';
        else if (contentType.includes('webm')) ext = 'webm';
        else if (contentType.includes('m4a') || contentType.includes('aac')) ext = 'm4a';

        const formData = new FormData();
        formData.append('file', new Blob([audioRes.data], { type: contentType }), `voice.${ext}`);
        formData.append('model', 'whisper-large-v3-turbo');

        const whisperRes = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${GROK_API_KEY}`
            },
            body: formData
        });

        const data = await whisperRes.json();
        if (!whisperRes.ok) {
            console.error('[WHISPER API ERROR]', whisperRes.status, JSON.stringify(data));
            return null;
        }

        const text = data && data.text ? String(data.text).trim() : '';
        console.log('[AUDIO TRANSCRIBED]:', text);
        return text || null;
    } catch (err) {
        console.error('[AUDIO TRANSCRIBE ERROR]', err.response ? err.response.data : err.message);
        return null;
    }
}

// Groq / AI se smart reply lene ka function (Clean, smooth, no-markdown)
async function askGrokAi(userText, historyMessages = [], isNewChat = false) {
    if (!GROK_API_KEY) {
        console.error('[GROQ CONFIG ERROR] API Key missing hai!');
        return { ok: false, text: null, error: 'API_KEY_MISSING' };
    }
    if (!GROK_API_URL || !GROK_MODEL) {
        console.error('[GROQ CONFIG ERROR] API URL ya Model missing hai!');
        return { ok: false, text: null, error: 'CONFIG_MISSING' };
    }

    const faqContext = Array.isArray(FAQ_DATA) && FAQ_DATA.length > 0
        ? JSON.stringify(FAQ_DATA)
        : '[]';

    const systemPrompt = [
        `You are a warm, friendly, and human-like customer support assistant for "${STORE_NAME}" on Instagram DM.`,
        `Official store data and policies (JSON):`,
        faqContext,
        `STRICT STYLE RULES:`,
        `1. NEVER use Markdown formatting like **, *, #, _, or bullet symbols. Write in plain, clean text only.`,
        `2. Talk smoothly and naturally like a real person on Instagram DM (in Hindi, Hinglish, English, or any Indian language matching the user).`,
        `3. Keep replies short, easy to read, and complete in one message. Avoid long robotic essays or too many numbered lists unless really needed.`,
        `4. Keep track of the ongoing chat so you don't repeat yourself.`,
        `5. ${isNewChat ? 'This is a fresh chat start; give a brief, warm greeting and ask how you can help.' : 'Do not repeat a welcome message in the middle of an ongoing conversation.'}`,
        `6. Only use the store data above for policies. If something is outside store info, politely ask them to contact 8130748293.`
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
        console.log(`[GROQ REQUEST] URL: ${GROK_API_URL} | Model: ${GROK_MODEL} | History: ${safeHistory.length}`);
        const response = await axios.post(
            GROK_API_URL,
            {
                model: GROK_MODEL,
                messages: payloadMessages,
                temperature: 0.5,
                max_tokens: 500
            },
            {
                headers: {
                    Authorization: `Bearer ${GROK_API_KEY}`,
                    'Content-Type': 'application/json'
                },
                timeout: 15000
            }
        );

        let aiText =
            response &&
            response.data &&
            Array.isArray(response.data.choices) &&
            response.data.choices[0] &&
            response.data.choices[0].message &&
            response.data.choices[0].message.content;

        if (!aiText) {
            console.error('[GROQ EMPTY RESPONSE]', JSON.stringify(response.data));
            return { ok: false, text: null, error: 'EMPTY_RESPONSE', raw: response.data };
        }

        // Extra safety: galti se aaye markdown stars/hashes hata dein
        aiText = String(aiText)
            .replace(/\*\*/g, '')
            .replace(/^\s*\*\s+/gm, '• ')
            .replace(/[#_`]/g, '')
            .trim();

        return { ok: true, text: aiText, error: null };
    } catch (err) {
        const status = err.response ? err.response.status : 'NO_RESPONSE';
        const errData = err.response ? err.response.data : err.message;
        console.error(`[GROQ API ERROR] Status: ${status} | Details:`, JSON.stringify(errData));
        return { ok: false, text: null, error: { status, details: errData } };
    }
}

async function getSmartReply(userText, senderId = null) {
    const cleanText = String(userText || '').trim();
    const isNewChat = isFreshGreeting(cleanText);
    const historyBeforeTurn = senderId ? [...getActiveSessionMessages(senderId, cleanText)] : [];

    const aiResult = await askGrokAi(cleanText, historyBeforeTurn, isNewChat);
    if (aiResult.ok && aiResult.text) {
        console.log('Reply Source: GROK_AI');
        if (senderId) {
            appendToSession(senderId, 'user', cleanText);
            appendToSession(senderId, 'assistant', aiResult.text);
        }
        return aiResult.text;
    }

    console.log('Reply Source: SAFE_FALLBACK | Reason:', JSON.stringify(aiResult.error));
    return SMALL_FALLBACK_TEXT;
}

// Comments ka data GitHub ki users file mein save karna
async function recordUserComment(logEntry) {
    const usersTargetFile = normalizeRepoPath(logEntry.targetFile || GITHUB_USERS_PATH);
    const latestUsers = await loadArrayFromTargetFile(usersTargetFile, USER_COMMENTS);

    const cleanEntry = { ...logEntry };
    delete cleanEntry.targetFile;

    latestUsers.push(cleanEntry);
    USER_COMMENTS = latestUsers;

    try {
        fs.writeFileSync(USERS_HISTORY_PATH, JSON.stringify(USER_COMMENTS, null, 2));
    } catch (err) {
        console.warn('Local users-history.json write warning:', err.message);
    }

    try {
        return await writeArrayToTargetFile(
            usersTargetFile,
            USER_COMMENTS,
            `Save comment data for ${cleanEntry.commenterId || cleanEntry.commentId || 'user'}`
        );
    } catch (ghErr) {
        console.error('GitHub comment save error:', ghErr.response ? ghErr.response.data : ghErr.message);
        return { saved: false, reason: ghErr.response ? ghErr.response.data : ghErr.message };
    }
}

function guardAdminPanel(req, res, next) {
    if (!ADMIN_KEY) {
        return next();
    }
    const providedKey = req.query.key || req.headers['x-admin-key'];
    if (providedKey === ADMIN_KEY) {
        return next();
    }
    return res.status(401).send('Unauthorized');
}

function resolveAdminHtmlPath() {
    const candidates = [
        path.join(__dirname, 'Public', 'index.html'),
        path.join(__dirname, 'public', 'index.html'),
        path.join(__dirname, 'index.html')
    ];
    for (const candidate of candidates) {
        if (fs.existsSync(candidate)) {
            return candidate;
        }
    }
    return candidates[0];
}

const ADMIN_HTML_PATH = resolveAdminHtmlPath();

app.get('/p', guardAdminPanel, (req, res) => {
    if (!fs.existsSync(ADMIN_HTML_PATH)) {
        return res.status(404).send('index.html not found');
    }
    return res.sendFile(ADMIN_HTML_PATH);
});

app.get('/', guardAdminPanel, (req, res) => {
    if (fs.existsSync(ADMIN_HTML_PATH)) {
        return res.sendFile(ADMIN_HTML_PATH);
    }
    return res.redirect('/p');
});

// Groq API ko browser se seedha test karne ka route
app.get('/api/test-groq', guardAdminPanel, async (req, res) => {
    const testMsg = String(req.query.msg || 'Hi, mujhe order ke baare mein janna hai');
    const result = await askGrokAi(testMsg, [], true);
    return res.json({
        ok: result.ok,
        configCheck: {
            hasApiKey: Boolean(GROK_API_KEY),
            keyPrefix: GROK_API_KEY ? `${GROK_API_KEY.slice(0, 4)}...` : 'MISSING',
            apiUrl: GROK_API_URL,
            model: GROK_MODEL
        },
        reply: result.text,
        error: result.error
    });
});

// Admin index.html se aayi fields ko specified GitHub file mein save karne ka route
app.post('/api/save-reel', guardAdminPanel, async (req, res) => {
    try {
        const body = req.body || {};
        const targetFile = normalizeRepoPath(
            body.targetFile || body.filePath || body.file || GITHUB_REELS_PATH
        );

        const incomingFields = {};
        if (body.reelUrl !== undefined) incomingFields.reelUrl = String(body.reelUrl).trim();
        if (body.keyword !== undefined) incomingFields.keyword = String(body.keyword).trim().toLowerCase();
        if (body.couponCode !== undefined) incomingFields.couponCode = String(body.couponCode).trim();
        if (body.dmMessage !== undefined) incomingFields.dmMessage = String(body.dmMessage).trim();
        if (body.followCheck !== undefined) incomingFields.followCheck = Boolean(body.followCheck);

        const reservedKeys = new Set([
            'targetFile',
            'filePath',
            'file',
            'reelUrl',
            'keyword',
            'couponCode',
            'dmMessage',
            'followCheck'
        ]);
        for (const [k, v] of Object.entries(body)) {
            if (!reservedKeys.has(k) && v !== undefined) {
                incomingFields[k] = v;
            }
        }

        const hasKeyword = Boolean(incomingFields.keyword);
        const hasCoupon = Boolean(incomingFields.couponCode);

        if (!hasKeyword && !hasCoupon && Object.keys(incomingFields).length === 0) {
            return res.status(400).json({
                success: false,
                message: 'Kam se kam ek valid field bhejein!'
            });
        }

        const currentList = await loadArrayFromTargetFile(
            targetFile,
            targetFile === normalizeRepoPath(GITHUB_USERS_PATH) ? USER_COMMENTS : SAVED_REELS
        );

        const existingIndex = hasKeyword
            ? currentList.findIndex(
                (item) => String(item.keyword || '').trim().toLowerCase() === incomingFields.keyword
            )
            : -1;

        const record = existingIndex >= 0
            ? {
                ...currentList[existingIndex],
                ...incomingFields,
                updatedAt: new Date().toISOString()
            }
            : {
                ...incomingFields,
                updatedAt: new Date().toISOString()
            };

        if (existingIndex >= 0) {
            currentList[existingIndex] = record;
        } else {
            currentList.push(record);
        }

        if (targetFile === normalizeRepoPath(GITHUB_REELS_PATH)) {
            applyReelsToMemory(currentList);
            if (hasKeyword && hasCoupon) {
                KEYWORD_COUPONS[incomingFields.keyword.toUpperCase()] = incomingFields.couponCode;
            }
        } else if (targetFile === normalizeRepoPath(GITHUB_USERS_PATH)) {
            USER_COMMENTS = currentList;
        } else if (targetFile === normalizeRepoPath(GITHUB_FAQ_PATH)) {
            FAQ_DATA = currentList;
        }

        let githubStatus = { saved: false, reason: 'Not attempted' };
        try {
            githubStatus = await writeArrayToTargetFile(
                targetFile,
                currentList,
                `Save to ${targetFile} (${incomingFields.keyword || 'record'})`
            );
        } catch (ghErr) {
            console.error('GitHub save error:', ghErr.response ? ghErr.response.data : ghErr.message);
            githubStatus = {
                saved: false,
                reason: ghErr.response ? ghErr.response.data : ghErr.message
            };
        }

        return res.json({
            success: true,
            targetFile,
            savedFields: Object.keys(incomingFields),
            message: `GitHub file "${targetFile}" mein save ho gaya!`,
            github: githubStatus,
            data: record
        });
    } catch (err) {
        console.error('Error in /api/save-reel:', err);
        return res.status(500).json({
            success: false,
            message: 'Server par save karte waqt error aaya!'
        });
    }
});

app.get('/api/reels', guardAdminPanel, (req, res) => {
    res.json({
        success: true,
        keywords: KEYWORD_COUPONS,
        reels: SAVED_REELS
    });
});

app.get('/api/user-comments', guardAdminPanel, (req, res) => {
    res.json({
        success: true,
        total: USER_COMMENTS.length,
        users: USER_COMMENTS
    });
});

app.get('/api/faqs', guardAdminPanel, (req, res) => {
    res.json({
        success: true,
        total: FAQ_DATA.length,
        faqs: FAQ_DATA
    });
});

app.get('/api/sync-github', guardAdminPanel, async (req, res) => {
    try {
        const result = await syncFromGitHub();
        return res.json({ success: true, ...result, keywords: KEYWORD_COUPONS, reels: SAVED_REELS });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

// 1. Webhook Verification (GET Endpoint for Meta Setup)
app.get('/webhook', (req, res) => {
    const VERIFY_TOKEN = process.env.VERIFY_TOKEN || 'pinkibotverify123';

    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];

    if (mode && token) {
        if (mode === 'subscribe' && token === VERIFY_TOKEN) {
            console.log('WEBHOOK_VERIFIED');
            return res.status(200).send(challenge);
        }
        return res.sendStatus(403);
    }
    return res.sendStatus(400);
});

async function sendInstagramMessage(senderAccountId, recipientId, responseMessage, commentId = null) {
    if (!PAGE_ACCESS_TOKEN || PAGE_ACCESS_TOKEN === 'Instagram_ai_123') {
        console.error('Missing valid PAGE_ACCESS_TOKEN / INSTAGRAM_ACCESS_TOKEN in environment or config.');
        return;
    }

    const igAccountId = ENV_INSTAGRAM_ACCOUNT_ID || senderAccountId;
    if (!igAccountId) {
        console.error('Missing Instagram Business Account ID (set INSTAGRAM_ACCOUNT_ID in env or check webhook entry.id).');
        return;
    }

    const recipientPayload = commentId ? { comment_id: commentId } : { id: recipientId };

    try {
        await axios.post(
            `https://graph.facebook.com/v21.0/${igAccountId}/messages`,
            {
                recipient: recipientPayload,
                message: { text: responseMessage }
            },
            {
                params: { access_token: PAGE_ACCESS_TOKEN }
            }
        );
        console.log(`DM sent successfully via IG Account ${igAccountId} to ${commentId ? `comment ${commentId}` : recipientId}`);
    } catch (error) {
        console.error('Error sending DM:', error.response ? error.response.data : error.message);
    }
}

// Kisi bhi Indian language mein comment ka meaning/name match karna + language detect karna
async function matchCommentKeywordAndLanguage(rawCommentText, validKeywords) {
    const cleanText = String(rawCommentText || '').trim();
    if (!cleanText || !Array.isArray(validKeywords) || validKeywords.length === 0) {
        return { matchedKeyword: null, language: 'Hinglish' };
    }

    const upperText = cleanText.toUpperCase();
    // 1. Fast direct English match
    const directMatch = validKeywords.find((kw) => upperText.includes(kw));
    if (directMatch) {
        return { matchedKeyword: directMatch, language: 'Hinglish' };
    }

    // 2. AI semantic + transliteration match across all Indian languages
    if (!GROK_API_KEY || !GROK_API_URL || !GROK_MODEL) {
        return { matchedKeyword: null, language: 'Hinglish' };
    }

    try {
        const response = await axios.post(
            GROK_API_URL,
            {
                model: GROK_MODEL,
                messages: [
                    {
                        role: 'system',
                        content: [
                            `You are a strict keyword matcher for Instagram comments across ALL Indian languages (Hindi, Hinglish, Marathi, Tamil, Telugu, Bengali, Gujarati, Punjabi, Kannada, Malayalam, Odia, Urdu, English, etc.).`,
                            `Valid target keywords: ${JSON.stringify(validKeywords)}`,
                            `Task: Check if the user's comment matches ANY target keyword by meaning, translation, transliteration (e.g. a name like "सत्यम" matching "SATYAM" or "पहला ऑर्डर" matching "FIRST ORDER"), or minor spelling typo.`,
                            `If the comment is just general praise or unrelated (like "nice", "super", "mast", emojis only), set matchedKeyword to null.`,
                            `Respond ONLY with valid JSON: {"matchedKeyword": "EXACT_TARGET_KEYWORD_OR_NULL", "language": "Detected language name e.g. Hindi, Tamil, Bengali, Marathi, English, Hinglish"}`
                        ].join('\n')
                    },
                    {
                        role: 'user',
                        content: `Comment: "${cleanText}"`
                    }
                ],
                temperature: 0.1,
                max_tokens: 80
            },
            {
                headers: {
                    Authorization: `Bearer ${GROK_API_KEY}`,
                    'Content-Type': 'application/json'
                },
                timeout: 10000
            }
        );

        const raw =
            response &&
            response.data &&
            Array.isArray(response.data.choices) &&
            response.data.choices[0] &&
            response.data.choices[0].message &&
            response.data.choices[0].message.content;

        if (!raw) return { matchedKeyword: null, language: 'Hinglish' };

        const jsonMatch = String(raw).match(/\{[\s\S]*\}/);
        if (!jsonMatch) return { matchedKeyword: null, language: 'Hinglish' };

        const parsed = JSON.parse(jsonMatch[0]);
        const matched = parsed.matchedKeyword ? String(parsed.matchedKeyword).trim().toUpperCase() : null;
        const isValid = matched && validKeywords.includes(matched);
        const language = parsed.language ? String(parsed.language).trim() : 'Hinglish';

        console.log(`[AI KEYWORD MATCH] Comment: "${cleanText}" => Keyword: ${isValid ? matched : 'NONE'} | Lang: ${language}`);
        return { matchedKeyword: isValid ? matched : null, language };
    } catch (err) {
        console.error('[AI KEYWORD MATCH ERROR]', err.response ? err.response.data : err.message);
        return { matchedKeyword: null, language: 'Hinglish' };
    }
}

// DM message ko user ki language mein translate/adapt karna (Coupon code hamesha English mein rahega)
async function localizeDmMessage(text, targetLanguage) {
    const cleanLang = String(targetLanguage || 'Hinglish').trim();
    if (!text || cleanLang.toLowerCase() === 'hinglish' || cleanLang.toLowerCase() === 'english') {
        return text;
    }
    if (!GROK_API_KEY || !GROK_API_URL || !GROK_MODEL) {
        return text;
    }

    try {
        const response = await axios.post(
            GROK_API_URL,
            {
                model: GROK_MODEL,
                messages: [
                    {
                        role: 'system',
                        content: `Translate the following short Instagram DM naturally into ${cleanLang}. Keep any brand names (@pinkilatestfashions.in), emojis, and coupon codes EXACTLY as they are in English. No markdown, no quotes, return only the translated message.`
                    },
                    {
                        role: 'user',
                        content: text
                    }
                ],
                temperature: 0.3,
                max_tokens: 200
            },
            {
                headers: {
                    Authorization: `Bearer ${GROK_API_KEY}`,
                    'Content-Type': 'application/json'
                },
                timeout: 10000
            }
        );

        const translated =
            response &&
            response.data &&
            Array.isArray(response.data.choices) &&
            response.data.choices[0] &&
            response.data.choices[0].message &&
            response.data.choices[0].message.content;

        return translated ? String(translated).replace(/[*#"`]/g, '').trim() : text;
    } catch (err) {
        console.warn('[LOCALIZE DM WARNING]', err.message);
        return text;
    }
}

// Comment par AI se smooth aur pyara public reply banwana (user ki language mein)
async function generatePublicCommentReply(commentText, matchedKeyword, language = 'Hinglish') {
    const fallbackReply = 'Check your DM! 😊';
    if (!GROK_API_KEY || !GROK_API_URL || !GROK_MODEL) {
        return fallbackReply;
    }

    try {
        const response = await axios.post(
            GROK_API_URL,
            {
                model: GROK_MODEL,
                messages: [
                    {
                        role: 'system',
                        content: `You are a friendly social media manager for "${STORE_NAME}" on Instagram. Write a very short, warm, cute public reply (1 line, max 10-12 words) in ${language} to a user's comment, letting them know you have sent the details/offer to their DM. Use 1 cute emoji. No markdown, no quotes.`
                    },
                    {
                        role: 'user',
                        content: `User commented: "${commentText}" (matched keyword: ${matchedKeyword})`
                    }
                ],
                temperature: 0.7,
                max_tokens: 45
            },
            {
                headers: {
                    Authorization: `Bearer ${GROK_API_KEY}`,
                    'Content-Type': 'application/json'
                },
                timeout: 10000
            }
        );

        let reply =
            response &&
            response.data &&
            Array.isArray(response.data.choices) &&
            response.data.choices[0] &&
            response.data.choices[0].message &&
            response.data.choices[0].message.content;

        if (!reply) return fallbackReply;
        return String(reply).replace(/[*#"`]/g, '').trim() || fallbackReply;
    } catch (err) {
        console.error('[COMMENT AI REPLY ERROR]', err.response ? err.response.data : err.message);
        return fallbackReply;
    }
}

// Check karna ki user page ko follow karta hai ya nahi (Meta Graph API)
async function checkIfUserFollows(userId) {
    if (!PAGE_ACCESS_TOKEN || !userId) return { checked: false, isFollowing: false };

    try {
        const res = await axios.get(`https://graph.facebook.com/v21.0/${userId}`, {
            params: {
                fields: 'is_user_follow_business',
                access_token: PAGE_ACCESS_TOKEN
            },
            timeout: 10000
        });
        const isFollowing = Boolean(res.data && res.data.is_user_follow_business);
        console.log(`[FOLLOW CHECK] User ${userId} following: ${isFollowing}`);
        return { checked: true, isFollowing };
    } catch (err) {
        console.warn(
            '[FOLLOW CHECK WARNING]',
            err.response ? JSON.stringify(err.response.data) : err.message
        );
        return { checked: false, isFollowing: false };
    }
}

async function replyToComment(commentId, replyText) {
    if (!PAGE_ACCESS_TOKEN || !commentId) return;

    try {
        await axios.post(
            `https://graph.facebook.com/v21.0/${commentId}/replies`,
            { message: replyText },
            { params: { access_token: PAGE_ACCESS_TOKEN } }
        );
        console.log(`Public comment reply sent on comment ${commentId}: "${replyText}"`);
    } catch (error) {
        console.error('Error replying to comment:', error.response ? error.response.data : error.message);
    }
}

// 2. Webhook Event Handler (POST Endpoint for Messages & Comments)
app.post('/webhook', async (req, res) => {
    const body = req.body;

    console.log('Incoming Webhook Payload:', JSON.stringify(body, null, 2));

    if (body && body.sample) {
        console.log('Meta Test Webhook Received Successfully!');
        return res.status(200).send('TEST_EVENT_RECEIVED');
    }

    try {
        if (body && body.object === 'instagram') {
            for (const entry of (body.entry || [])) {
                const webhookAccountId = entry.id;

                const changes = entry.changes || [];
                for (const change of changes) {
                    console.log(`Detected change field: ${change.field}`);

                    if (change.field === 'comments' && change.value) {
                        console.log('New Comment Received:', JSON.stringify(change.value));

                        const commentId = change.value.id;
                        const rawCommentText = String(change.value.text || '').trim();
                        const commenterId = change.value.from ? change.value.from.id : null;

                        if (commenterId && commenterId === (ENV_INSTAGRAM_ACCOUNT_ID || webhookAccountId)) {
                            continue;
                        }

                        const validKeywords = Object.keys(KEYWORD_COUPONS);
                        const { matchedKeyword, language } = await matchCommentKeywordAndLanguage(
                            rawCommentText,
                            validKeywords
                        );

                        if (matchedKeyword && commentId) {
                            const matchedRecord = SAVED_REELS.find(
                                (item) => String(item.keyword || '').trim().toUpperCase() === matchedKeyword
                            );

                            const couponCode =
                                (matchedRecord && matchedRecord.couponCode) || KEYWORD_COUPONS[matchedKeyword] || '';
                            const customDmMessage =
                                matchedRecord && matchedRecord.dmMessage ? String(matchedRecord.dmMessage).trim() : '';
                            const reelUrl = (matchedRecord && matchedRecord.reelUrl) || '';
                            const followCheck = Boolean(matchedRecord && matchedRecord.followCheck);

                            // Public reply har baar normal aur pyara jayega (user ki language mein)
                            const publicReply = await generatePublicCommentReply(rawCommentText, matchedKeyword, language);
                            await replyToComment(commentId, publicReply);

                            // LAYER 1: Check karein ki is user ko ye coupon pehle mil chuka hai ya nahi
                            const alreadyClaimed = USER_COMMENTS.some(
                                (entry) =>
                                    String(entry.commenterId || '') === String(commenterId || '') &&
                                    String(entry.matchedKeyword || '').trim().toUpperCase() === matchedKeyword &&
                                    entry.couponDelivered !== false
                            );

                            if (alreadyClaimed) {
                                console.log(`[DUPLICATE BLOCKED] User ${commenterId} already claimed ${matchedKeyword}`);
                                const dupMsg = await localizeDmMessage(
                                    `Namaste! Aapko "${matchedKeyword}" offer ka coupon pehle hi mil chuka hai. Har user ek hi baar ye coupon le sakta hai. 😊`,
                                    language
                                );
                                await sendInstagramMessage(webhookAccountId, commenterId, dupMsg, commentId);
                                continue;
                            }

                            // LAYER 2: Agar followCheck ON hai, to follow status verify karein
                            if (followCheck && commenterId) {
                                const followStatus = await checkIfUserFollows(commenterId);
                                if (!followStatus.isFollowing) {
                                    console.log(`[FOLLOW REQUIRED] User ${commenterId} is not following yet.`);
                                    const followMsg = await localizeDmMessage(
                                        `Namaste! Ye exclusive coupon sirf hamare followers ke liye hai. Kripya pehle @pinkilatestfashions.in ko follow karein aur phir dobara "${matchedKeyword}" comment karein! 🌸`,
                                        language
                                    );
                                    await sendInstagramMessage(webhookAccountId, commenterId, followMsg, commentId);
                                    continue;
                                }
                            }

                            // LAYER 3: Dono condition pass hone par hi DM + Coupon bhejein
                            const baseDmText = customDmMessage
                                ? customDmMessage
                                : `Namaste! Aapke "${matchedKeyword}" comment ke liye aapka coupon code hai:`;

                            let dmText = await localizeDmMessage(baseDmText, language);

                            // Agar message mein coupon code nahi likha hai, to niche English mein jodein
                            if (couponCode && !dmText.toUpperCase().includes(couponCode.toUpperCase())) {
                                dmText = `${dmText}\n\nCoupon Code: ${couponCode}`;
                            }

                            await sendInstagramMessage(webhookAccountId, commenterId, dmText, commentId);

                            await recordUserComment({
                                commenterId: commenterId || null,
                                commentId,
                                commentText: rawCommentText,
                                matchedKeyword,
                                detectedLanguage: language,
                                couponCode,
                                reelUrl,
                                dmMessage: dmText,
                                followCheck,
                                couponDelivered: true,
                                repliedAt: new Date().toISOString()
                            });
                        }
                    } else if (change.field === 'messages' && change.value) {
                        console.log('New Message via changes:', JSON.stringify(change.value));

                        const senderId = change.value.sender ? change.value.sender.id : null;
                        if (senderId) {
                            await sendInstagramMessage(webhookAccountId, senderId, 'Namaste! Ye Test Tool ka auto-reply hai.');
                        }
                    }
                }

                const messaging = entry.messaging || [];
                for (const event of messaging) {
                    if (event.message && !event.message.is_echo) {
                        const senderId = event.sender && event.sender.id;
                        if (!senderId) continue;

                        let messageText = event.message.text ? event.message.text.trim() : '';

                        // Agar text nahi hai, to audio attachment check karein
                        if (!messageText && Array.isArray(event.message.attachments)) {
                            const audioAttachment = event.message.attachments.find(
                                (att) => att && att.type === 'audio' && att.payload && att.payload.url
                            );

                            if (audioAttachment) {
                                console.log(`Received Audio DM from ${senderId}`);
                                const transcribed = await transcribeInstagramAudio(audioAttachment.payload.url);
                                if (transcribed) {
                                    messageText = transcribed;
                                } else {
                                    await sendInstagramMessage(
                                        webhookAccountId,
                                        senderId,
                                        'Maaf karna, main aapka voice note samajh nahi paya. Kripya type karke bhejein.'
                                    );
                                    continue;
                                }
                            }
                        }

                        if (messageText) {
                            console.log(`Processing DM from ${senderId}: ${messageText}`);
                            const replyText = await getSmartReply(messageText, senderId);
                            await sendInstagramMessage(webhookAccountId, senderId, replyText);
                        }
                    }
                }
            }
            return res.status(200).send('EVENT_RECEIVED');
        }

        return res.sendStatus(404);
    } catch (err) {
        console.error('Error processing webhook:', err);
        return res.status(500).send('Internal Server Error');
    }
});

app.listen(PORT, async () => {
    console.log(`Pinki Bot Server is running on port ${PORT}`);
    console.log('[GROQ ENV CHECK]', {
        hasApiKey: Boolean(GROK_API_KEY),
        keyPrefix: GROK_API_KEY ? `${GROK_API_KEY.slice(0, 4)}...` : 'MISSING',
        apiUrl: GROK_API_URL,
        model: GROK_MODEL
    });
    try {
        const syncRes = await syncFromGitHub();
        console.log('Startup GitHub sync:', JSON.stringify(syncRes));
    } catch (e) {
        console.warn('Startup GitHub sync failed:', e.message);
    }
});
