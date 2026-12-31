const express = require('express');
const bodyParser = require('body-parser');
const axios = require('axios');
const path = require('path');
const fs = require('fs');
const vm = require('vm');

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
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-admin-key, x-admin-password');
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

const ADMIN_PASSWORD = (process.env.ADMIN_PASSWORD || process.env.ADMIN_KEY || '').trim();

// Groq / Grok AI settings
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

// Bot GitHub repo aur token
const GITHUB_TOKEN = (process.env.GITHUB_TOKEN || '').trim();
const GITHUB_REPO = (process.env.GITHUB_REPO || 'satyamkumarchaurasia62-crypto/Instagram-ai-bot').trim();
const GITHUB_BRANCH = (process.env.GITHUB_BRANCH || 'main').trim();
const GITHUB_REELS_PATH = (process.env.GITHUB_REELS_PATH || 'reels-data.json').trim();
const GITHUB_USERS_PATH = (process.env.GITHUB_USERS_PATH || 'users-history.json').trim();
const GITHUB_FAQ_PATH = (process.env.GITHUB_FAQ_PATH || 'faq.json').trim();
const GITHUB_PENDING_PATH = (process.env.GITHUB_PENDING_PATH || 'pending-claims.json').trim();

// Website product.js (GitHub) settings
const WEBSITE_GITHUB_TOKEN = (process.env.WEBSITE_GITHUB_TOKEN || GITHUB_TOKEN || '').trim();
const WEBSITE_GITHUB_REPO = (process.env.WEBSITE_GITHUB_REPO || 'satyamkumarchaurasia62-crypto/pinki-latest-fashion').trim();
const WEBSITE_GITHUB_BRANCH = (process.env.WEBSITE_GITHUB_BRANCH || 'main').trim();
const WEBSITE_PRODUCTS_PATH = (process.env.WEBSITE_PRODUCTS_PATH || 'product.js').trim();
const WEBSITE_BASE_URL = (process.env.WEBSITE_BASE_URL || 'https://pinkilatestfashions.in').trim().replace(/\/+$/, '');

let CACHED_WEBSITE_PRODUCTS = [];
let LAST_PRODUCTS_FETCH_AT = 0;
const PRODUCTS_CACHE_TTL_MS = 2 * 60 * 1000; // Har 2 minute mein fresh load hoga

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
let PENDING_CLAIMS = [];

const USER_SESSIONS = new Map();
const PENDING_CLAIM_TTL_MS = 24 * 60 * 60 * 1000; // 24 ghante tak valid

const MAX_HISTORY_MESSAGES = 8;
const SESSION_TIMEOUT_MS = 2 * 60 * 60 * 1000;
const SMALL_FALLBACK_TEXT = `Maaf karna, abhi jawab taiyar nahi ho paya. Kripya thodi der baad dobara poochein.`;

const REELS_DATA_PATH = path.join(__dirname, 'reels-data.json');
const USERS_HISTORY_PATH = path.join(__dirname, 'users-history.json');
const FAQ_DATA_PATH = path.join(__dirname, 'faq.json');
const PENDING_CLAIMS_PATH = path.join(__dirname, 'pending-claims.json');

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

// Pending Claims ko GitHub file (pending-claims.json) mein save/update karna
async function upsertPendingClaim(claimObj) {
    const latestPending = await loadArrayFromTargetFile(GITHUB_PENDING_PATH, PENDING_CLAIMS);
    const now = Date.now();

    const cleaned = latestPending.filter(
        (item) =>
            item &&
            String(item.userId || '') !== String(claimObj.userId) &&
            (now - (item.createdAt || 0) < PENDING_CLAIM_TTL_MS)
    );

    cleaned.push(claimObj);
    PENDING_CLAIMS = cleaned;

    try {
        fs.writeFileSync(PENDING_CLAIMS_PATH, JSON.stringify(PENDING_CLAIMS, null, 2));
    } catch (e) {
        console.warn('Local pending-claims.json write warning:', e.message);
    }

    try {
        await writeArrayToTargetFile(
            GITHUB_PENDING_PATH,
            PENDING_CLAIMS,
            `Save pending claim for user ${claimObj.userId}`
        );
    } catch (ghErr) {
        console.error('GitHub pending-claims save error:', ghErr.response ? ghErr.response.data : ghErr.message);
    }
}

// Pending Claim ko GitHub file se hatana jab coupon deliver ho jaye
async function removePendingClaim(userId) {
    const latestPending = await loadArrayFromTargetFile(GITHUB_PENDING_PATH, PENDING_CLAIMS);
    const filtered = latestPending.filter(
        (item) => item && String(item.userId || '') !== String(userId)
    );
    PENDING_CLAIMS = filtered;

    try {
        fs.writeFileSync(PENDING_CLAIMS_PATH, JSON.stringify(PENDING_CLAIMS, null, 2));
    } catch (e) {
        console.warn('Local pending-claims.json write warning:', e.message);
    }

    try {
        await writeArrayToTargetFile(
            GITHUB_PENDING_PATH,
            PENDING_CLAIMS,
            `Clear pending claim for user ${userId}`
        );
    } catch (ghErr) {
        console.error('GitHub pending-claims delete error:', ghErr.response ? ghErr.response.data : ghErr.message);
    }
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

    const pendingData = await loadArrayFromTargetFile(GITHUB_PENDING_PATH, []);
    PENDING_CLAIMS = pendingData;
    try {
        fs.writeFileSync(PENDING_CLAIMS_PATH, JSON.stringify(PENDING_CLAIMS, null, 2));
    } catch (e) {
        console.warn('Local pending-claims file write warning:', e.message);
    }

    return {
        reelsLoaded: SAVED_REELS.length,
        usersLoaded: USER_COMMENTS.length,
        faqsLoaded: FAQ_DATA.length,
        pendingLoaded: PENDING_CLAIMS.length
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

function isFollowConfirmReply(text) {
    const cleaned = String(text || '')
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .trim();
    if (!cleaned) return false;

    const confirmWords = [
        'done', 'followed', 'follow', 'following', 'yes', 'haan', 'ha', 'han',
        'ok', 'okay', 'ho gaya', 'hogaya', 'kar diya', 'kardiya', 'check', 'unlock',
        'hi', 'hii', 'hello', 'hey'
    ];
    return confirmWords.some((w) => cleaned === w || cleaned.includes(w));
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

// GitHub se product.js fetch karke PINKI_MART_PRODUCTS array nikalna
async function fetchWebsiteProducts() {
    const now = Date.now();
    if (CACHED_WEBSITE_PRODUCTS.length > 0 && (now - LAST_PRODUCTS_FETCH_AT < PRODUCTS_CACHE_TTL_MS)) {
        return CACHED_WEBSITE_PRODUCTS;
    }

    if (!WEBSITE_GITHUB_TOKEN || !WEBSITE_GITHUB_REPO) {
        console.warn('[PRODUCTS FETCH] WEBSITE_GITHUB_TOKEN ya REPO missing hai.');
        return CACHED_WEBSITE_PRODUCTS;
    }

    try {
        const apiUrl = `https://api.github.com/repos/${WEBSITE_GITHUB_REPO}/contents/${WEBSITE_PRODUCTS_PATH}`;
        const res = await axios.get(apiUrl, {
            params: { ref: WEBSITE_GITHUB_BRANCH, t: Date.now() },
            headers: {
                Authorization: `Bearer ${WEBSITE_GITHUB_TOKEN}`,
                Accept: 'application/vnd.github+json',
                'X-GitHub-Api-Version': '2022-11-28'
            },
            timeout: 12000
        });

        const base64Content = (res.data && res.data.content) ? res.data.content.replace(/\n/g, '') : '';
        if (!base64Content) return CACHED_WEBSITE_PRODUCTS;

        const jsCode = Buffer.from(base64Content, 'base64').toString('utf8');

        // Safe sandbox mein product.js run karke array nikalna
        const sandbox = { module: { exports: {} }, exports: {}, window: {} };
        vm.runInNewContext(jsCode, sandbox, { timeout: 1000 });

        const extracted =
            (sandbox.module && sandbox.module.exports && sandbox.module.exports.PINKI_MART_PRODUCTS) ||
            (sandbox.window && sandbox.window.PINKI_MART_PRODUCTS) ||
            [];

        if (Array.isArray(extracted) && extracted.length > 0) {
            CACHED_WEBSITE_PRODUCTS = extracted;
            LAST_PRODUCTS_FETCH_AT = now;
            console.log(`[PRODUCTS SYNC] Loaded ${extracted.length} products from ${WEBSITE_PRODUCTS_PATH}`);
        }
        return CACHED_WEBSITE_PRODUCTS;
    } catch (err) {
        console.error('[PRODUCTS FETCH ERROR]', err.response ? err.response.data : err.message);
        return CACHED_WEBSITE_PRODUCTS;
    }
}

// Customer ke sawal ke hisaab se matching products + stock + link nikalna
async function searchWebsiteProducts(query = '', maxPrice = null) {
    const products = await fetchWebsiteProducts();
    if (!Array.isArray(products) || products.length === 0) {
        return { found: false, message: 'Abhi product catalog load nahi ho paya.' };
    }

    const cleanQuery = String(query || '').toLowerCase().trim();
    const tokens = cleanQuery.split(/\s+/).filter((t) => t.length > 1);

    let scored = products.map((p) => {
        const haystack = [
            p.id,
            p.title,
            p.category,
            p.fabric,
            p.design,
            p.color,
            p.description,
            ...(Array.isArray(p.keywords) ? p.keywords : [])
        ]
            .filter(Boolean)
            .join(' ')
            .toLowerCase();

        let score = 0;
        if (cleanQuery && haystack.includes(cleanQuery)) score += 5;
        for (const token of tokens) {
            if (haystack.includes(token)) score += 2;
        }
        return { product: p, score };
    });

    if (maxPrice && Number(maxPrice) > 0) {
        scored = scored.filter((item) => Number(item.product.price) <= Number(maxPrice));
    }

    let matches = tokens.length > 0
        ? scored.filter((s) => s.score > 0).sort((a, b) => b.score - a.score)
        : scored;

    if (matches.length === 0 && (cleanQuery === '' || cleanQuery.includes('all') || cleanQuery.includes('suit') || cleanQuery.includes('collection'))) {
        matches = scored;
    }

    const topResults = matches.slice(0, 3).map(({ product: p }) => ({
        id: p.id,
        title: p.title,
        category: p.category,
        fabric: p.fabric,
        color: p.color,
        price: p.price,
        mrp: p.mrp,
        inStock: Boolean(p.inStock),
        sizes: Array.isArray(p.sizes) ? p.sizes : [],
        orderLink: `${WEBSITE_BASE_URL}/?product=${encodeURIComponent(p.id)}`
    }));

    if (topResults.length === 0) {
        return {
            found: false,
            message: 'Is query se koi exact product nahi mila.',
            storeLink: WEBSITE_BASE_URL
        };
    }

    return { found: true, count: topResults.length, products: topResults };
}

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
        `You are a warm, friendly, and human-like customer support & shopping assistant for "${STORE_NAME}" on Instagram DM.`,
        `Official store data and policies (JSON):`,
        faqContext,
        `PRODUCT & LIVE STOCK RULES:`,
        `- Whenever the user asks about any suit, outfit, color, fabric (cotton, georgette, silk, rayon, linen), size, price, budget, or stock availability, ALWAYS call the "search_products" tool first.`,
        `- Share the exact title, price, available sizes, stock status (In Stock / Out of Stock), and the exact "orderLink" returned by the tool so they can order directly.`,
        `- Show max 3 best matching products and keep the total reply strictly under 750 characters.`,
        `- NEVER make up products, prices, or links on your own.`,
        `STRICT STYLE RULES:`,
        `1. NEVER use Markdown formatting like **, *, #, _, or [text](url). Write plain URLs directly so Instagram makes them clickable.`,
        `2. Talk smoothly and naturally like a real person on Instagram DM (in Hindi, Hinglish, English, or any Indian language matching the user).`,
        `3. Keep replies short, easy to read, and complete in one message.`,
        `4. Keep track of the ongoing chat so you don't repeat yourself.`,
        `5. ${isNewChat ? 'This is a fresh chat start; give a brief, warm greeting and ask how you can help.' : 'Do not repeat a welcome message in the middle of an ongoing conversation.'}`,
        `6. Only use store data and tool results. If something is outside store info, politely ask them to contact 8130748293.`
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

    const tools = [
        {
            type: 'function',
            function: {
                name: 'search_products',
                description: 'Search Pinki Latest Fashions catalog for live stock, price, sizes, fabric, color, and direct product order link.',
                parameters: {
                    type: 'object',
                    properties: {
                        query: {
                            type: 'string',
                            description: 'Product name, color, fabric, category, or style e.g. "pink cotton suit", "sharara", "alia cut", "PM-101", or "" for general collection.'
                        },
                        maxPrice: {
                            type: 'number',
                            description: 'Optional maximum budget in INR if user mentions a price limit e.g. 1000 or 1500.'
                        }
                    },
                    required: ['query']
                }
            }
        }
    ];

    try {
        console.log(`[GROQ REQUEST] URL: ${GROK_API_URL} | Model: ${GROK_MODEL} | History: ${safeHistory.length}`);
        const response = await axios.post(
            GROK_API_URL,
            {
                model: GROK_MODEL,
                messages: payloadMessages,
                tools,
                tool_choice: 'auto',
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

        const firstMessage =
            response &&
            response.data &&
            Array.isArray(response.data.choices) &&
            response.data.choices[0] &&
            response.data.choices[0].message;

        if (!firstMessage) {
            console.error('[GROQ EMPTY RESPONSE]', JSON.stringify(response.data));
            return { ok: false, text: null, error: 'EMPTY_RESPONSE', raw: response.data };
        }

        let aiText = firstMessage.content || '';

        // Agar Groq ne search_products tool call kiya hai:
        if (Array.isArray(firstMessage.tool_calls) && firstMessage.tool_calls.length > 0) {
            const toolCall = firstMessage.tool_calls[0];
            let args = {};
            try {
                args = JSON.parse((toolCall.function && toolCall.function.arguments) || '{}');
            } catch (e) {
                args = { query: userText };
            }

            console.log('[TOOL CALL] search_products:', JSON.stringify(args));
            const productResult = await searchWebsiteProducts(args.query || '', args.maxPrice || null);

            const secondResponse = await axios.post(
                GROK_API_URL,
                {
                    model: GROK_MODEL,
                    messages: [
                        ...payloadMessages,
                        firstMessage,
                        {
                            role: 'tool',
                            tool_call_id: toolCall.id,
                            content: JSON.stringify(productResult)
                        }
                    ],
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

            aiText =
                secondResponse &&
                secondResponse.data &&
                Array.isArray(secondResponse.data.choices) &&
                secondResponse.data.choices[0] &&
                secondResponse.data.choices[0].message &&
                secondResponse.data.choices[0].message.content;
        }

        if (!aiText) {
            console.error('[GROQ EMPTY RESPONSE]', JSON.stringify(response.data));
            return { ok: false, text: null, error: 'EMPTY_RESPONSE' };
        }

        aiText = String(aiText)
            .replace(/<think>[\s\S]*?<\/think>/gi, '') // Qwen ka thinking text hatane ke liye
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

// Admin API Security Middleware
function guardAdminPanel(req, res, next) {
    if (!ADMIN_PASSWORD) {
        return res.status(500).json({ success: false, message: 'Server par ADMIN_PASSWORD set nahi hai!' });
    }
    const providedPass = (
        req.headers['x-admin-password'] ||
        req.headers['x-admin-key'] ||
        req.query.key ||
        ''
    ).trim();

    if (providedPass && providedPass === ADMIN_PASSWORD) {
        return next();
    }
    return res.status(401).json({ success: false, message: 'Unauthorized! Galat password.' });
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

app.get('/p', (req, res) => {
    if (!fs.existsSync(ADMIN_HTML_PATH)) {
        return res.status(404).send('index.html not found');
    }
    return res.sendFile(ADMIN_HTML_PATH);
});

app.get('/', (req, res) => {
    if (fs.existsSync(ADMIN_HTML_PATH)) {
        return res.sendFile(ADMIN_HTML_PATH);
    }
    return res.redirect('/p');
});

app.post('/api/admin-login', (req, res) => {
    if (!ADMIN_PASSWORD) {
        return res.status(500).json({ success: false, message: 'Server par ADMIN_PASSWORD set nahi hai!' });
    }
    const providedPass = String((req.body && req.body.password) || '').trim();
    if (providedPass && providedPass === ADMIN_PASSWORD) {
        return res.json({ success: true });
    }
    return res.status(401).json({ success: false, message: 'Galat password!' });
});

app.get('/api/instagram-posts', guardAdminPanel, async (req, res) => {
    try {
        if (!PAGE_ACCESS_TOKEN) {
            return res.status(400).json({ success: false, message: 'INSTAGRAM_ACCESS_TOKEN missing hai!' });
        }

        const apiUrl = ENV_INSTAGRAM_ACCOUNT_ID
            ? `https://graph.facebook.com/v21.0/${ENV_INSTAGRAM_ACCOUNT_ID}/media`
            : `https://graph.instagram.com/me/media`;

        const igRes = await axios.get(apiUrl, {
            params: {
                fields: 'id,caption,permalink,media_type,timestamp',
                limit: 30,
                access_token: PAGE_ACCESS_TOKEN
            },
            timeout: 15000
        });

        return res.json({
            success: true,
            posts: (igRes.data && igRes.data.data) ? igRes.data.data : []
        });
    } catch (err) {
        console.error('IG Posts Fetch Error:', err.response ? err.response.data : err.message);
        return res.status(500).json({
            success: false,
            message: 'Instagram posts fetch karne mein error aaya!'
        });
    }
});

app.get('/api/test-groq', guardAdminPanel, async (req, res) => {
    const testMsg = String(req.query.msg || 'Cotton suit under 1000 hai kya?');
    const result = await askGrokAi(testMsg, [], true);
    return res.json({
        ok: result.ok,
        configCheck: {
            hasApiKey: Boolean(GROK_API_KEY),
            hasWebsiteToken: Boolean(WEBSITE_GITHUB_TOKEN),
            productsLoaded: CACHED_WEBSITE_PRODUCTS.length,
            apiUrl: GROK_API_URL,
            model: GROK_MODEL
        },
        reply: result.text,
        error: result.error
    });
});

app.post('/api/save-reel', guardAdminPanel, async (req, res) => {
    try {
        const body = req.body || {};
        const targetFile = normalizeRepoPath(
            body.targetFile || body.filePath || body.file || GITHUB_REELS_PATH
        );

        const incomingFields = {};
        if (body.mediaId !== undefined) incomingFields.mediaId = String(body.mediaId).trim();
        if (body.caption !== undefined) incomingFields.caption = String(body.caption).trim();
        if (body.reelUrl !== undefined) incomingFields.reelUrl = String(body.reelUrl).trim();
        if (body.keyword !== undefined) incomingFields.keyword = String(body.keyword).trim().toLowerCase();
        if (body.couponCode !== undefined) incomingFields.couponCode = String(body.couponCode).trim();
        if (body.dmMessage !== undefined) incomingFields.dmMessage = String(body.dmMessage).trim();
        if (body.followCheck !== undefined) incomingFields.followCheck = Boolean(body.followCheck);

        const hasMediaId = Boolean(incomingFields.mediaId);
        const hasKeyword = Boolean(incomingFields.keyword);
        const hasCoupon = Boolean(incomingFields.couponCode);

        if (!hasMediaId && !hasKeyword && !hasCoupon) {
            return res.status(400).json({
                success: false,
                message: 'Kam se kam ek valid field bhejein!'
            });
        }

        const currentList = await loadArrayFromTargetFile(
            targetFile,
            targetFile === normalizeRepoPath(GITHUB_USERS_PATH) ? USER_COMMENTS : SAVED_REELS
        );

        let existingIndex = -1;
        if (hasMediaId) {
            existingIndex = currentList.findIndex(
                (item) => String(item.mediaId || '').trim() === incomingFields.mediaId
            );
        } else if (hasKeyword) {
            existingIndex = currentList.findIndex(
                (item) => String(item.keyword || '').trim().toLowerCase() === incomingFields.keyword
            );
        }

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
                `Save/Update reel ${incomingFields.mediaId || incomingFields.keyword || 'record'}`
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
            message: existingIndex >= 0 ? 'Reel automation update ho gaya!' : 'Reel automation save ho gaya!',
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

app.delete('/api/delete-reel/:mediaId', guardAdminPanel, async (req, res) => {
    try {
        const targetId = String(req.params.mediaId || '').trim();
        if (!targetId) {
            return res.status(400).json({ success: false, message: 'mediaId missing hai!' });
        }

        const currentList = await loadArrayFromTargetFile(GITHUB_REELS_PATH, SAVED_REELS);
        const filteredList = currentList.filter(
            (item) => String(item.mediaId || '').trim() !== targetId
        );

        applyReelsToMemory(filteredList);

        await writeArrayToTargetFile(
            GITHUB_REELS_PATH,
            filteredList,
            `Delete reel automation ${targetId}`
        );

        return res.json({ success: true, message: 'Automation delete ho gaya!' });
    } catch (err) {
        console.error('Error in /api/delete-reel:', err);
        return res.status(500).json({ success: false, message: 'Delete karte waqt error aaya!' });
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

app.get('/api/pending-claims', guardAdminPanel, (req, res) => {
    res.json({
        success: true,
        total: PENDING_CLAIMS.length,
        pending: PENDING_CLAIMS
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
        LAST_PRODUCTS_FETCH_AT = 0; // Force fresh product.js reload
        const products = await fetchWebsiteProducts();
        return res.json({
            success: true,
            ...result,
            productsLoaded: products.length,
            keywords: KEYWORD_COUPONS,
            reels: SAVED_REELS
        });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

// 1. Webhook Verification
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

async function sendInstagramMessage(senderAccountId, recipientId, responseMessage, commentId = null, quickReplies = null) {
    if (!PAGE_ACCESS_TOKEN || PAGE_ACCESS_TOKEN === 'Instagram_ai_123') {
        console.error('Missing valid PAGE_ACCESS_TOKEN / INSTAGRAM_ACCESS_TOKEN.');
        return;
    }

    const igAccountId = ENV_INSTAGRAM_ACCOUNT_ID || senderAccountId;
    if (!igAccountId) {
        console.error('Missing Instagram Business Account ID.');
        return;
    }

    // Agar message 950 characters se lamba hai to 2+ parts mein bhejein (Instagram 1000 char limit)
    const fullText = String(responseMessage || '').trim();
    if (!fullText) return;

    if (fullText.length > 950 && !commentId) {
        const chunks = fullText.match(/[\s\S]{1,900}(?:\s|$)/g) || [fullText.slice(0, 950)];
        for (let i = 0; i < chunks.length; i++) {
            const isLast = i === chunks.length - 1;
            const part = chunks[i].trim();
            if (part) {
                await sendInstagramMessage(senderAccountId, recipientId, part, null, isLast ? quickReplies : null);
            }
        }
        return;
    }

    const recipientPayload = commentId ? { comment_id: commentId } : { id: recipientId };
    const messagePayload = { text: fullText.slice(0, 990) };

    if (!commentId && Array.isArray(quickReplies) && quickReplies.length > 0) {
        messagePayload.quick_replies = quickReplies;
    }

    try {
        await axios.post(
            `https://graph.facebook.com/v21.0/${igAccountId}/messages`,
            {
                recipient: recipientPayload,
                message: messagePayload
            },
            {
                params: { access_token: PAGE_ACCESS_TOKEN }
            }
        );
        console.log(`DM sent successfully via IG Account ${igAccountId} to ${commentId ? `comment ${commentId}` : recipientId}`);
    } catch (error) {
        if (messagePayload.quick_replies) {
            try {
                await axios.post(
                    `https://graph.facebook.com/v21.0/${igAccountId}/messages`,
                    {
                        recipient: recipientPayload,
                        message: { text: fullText.slice(0, 990) }
                    },
                    { params: { access_token: PAGE_ACCESS_TOKEN } }
                );
                return;
            } catch (fallbackErr) {
                console.error('Fallback DM error:', fallbackErr.response ? fallbackErr.response.data : fallbackErr.message);
                return;
            }
        }
        console.error('Error sending DM:', error.response ? error.response.data : error.message);
    }
}

async function matchCommentKeywordAndLanguage(rawCommentText, validKeywords) {
    const cleanText = String(rawCommentText || '').trim();
    if (!cleanText || !Array.isArray(validKeywords) || validKeywords.length === 0) {
        return { matchedKeyword: null, language: 'Hinglish' };
    }

    const upperText = cleanText.toUpperCase();
    const directMatch = validKeywords.find((kw) => upperText.includes(kw));
    if (directMatch) {
        return { matchedKeyword: directMatch, language: 'Hinglish' };
    }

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
                            `Task: Check if the user's comment matches ANY target keyword by meaning, translation, transliteration, or minor spelling typo.`,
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

        return { matchedKeyword: isValid ? matched : null, language };
    } catch (err) {
        console.error('[AI KEYWORD MATCH ERROR]', err.response ? err.response.data : err.message);
        return { matchedKeyword: null, language: 'Hinglish' };
    }
}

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
                        content: `Translate the following short Instagram DM naturally into ${cleanLang}. Keep any brand names (@pinkilatestfashions.in), the words DONE and Hi, emojis, and coupon codes EXACTLY as they are in English. No markdown, no quotes, return only the translated message.`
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

        return translated
            ? String(translated).replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/[*#"`]/g, '').trim()
            : text;
    } catch (err) {
        console.warn('[LOCALIZE DM WARNING]', err.message);
        return text;
    }
}

// Public Comment Reply (needsDmHint = true hone par user ko 'Hi' bhejne ka instruction dega)
async function generatePublicCommentReply(commentText, matchedKeyword, language = 'Hinglish', needsDmHint = false) {
    const fallbackReply = needsDmHint
        ? 'Details DM mein bhej di hain! 😊 Agar privacy settings ki wajah se DM nahi aaya, to inbox mein bas "Hi" bhej dein—coupon turant mil jayega! ✨'
        : 'Details DM mein bhej di hain, check karo! 😊';

    if (!GROK_API_KEY || !GROK_API_URL || !GROK_MODEL) {
        return fallbackReply;
    }

    const instruction = needsDmHint
        ? `Write a warm, short public reply (max 22 words) in ${language} saying details are sent to DM, and if they didn't receive it due to Instagram privacy settings (Message Requests off), just send "Hi" in our inbox to get the coupon instantly. Use 1 cute emoji. No markdown, no quotes.`
        : `Write a very short, warm, cute public reply (1 line, max 10-12 words) in ${language} letting them know you have sent the details/offer to their DM. Use 1 cute emoji. No markdown, no quotes.`;

    try {
        const response = await axios.post(
            GROK_API_URL,
            {
                model: GROK_MODEL,
                messages: [
                    {
                        role: 'system',
                        content: `You are a friendly social media manager for "${STORE_NAME}" on Instagram. ${instruction}`
                    },
                    {
                        role: 'user',
                        content: `User commented: "${commentText}" (matched keyword: ${matchedKeyword})`
                    }
                ],
                temperature: 0.7,
                max_tokens: 75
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
        return String(reply).replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/[*#"`]/g, '').trim() || fallbackReply;
    } catch (err) {
        console.error('[COMMENT AI REPLY ERROR]', err.response ? err.response.data : err.message);
        return fallbackReply;
    }
}

// Check follow status + detect #230 (user has never DMed before)
async function checkIfUserFollows(userId) {
    if (!PAGE_ACCESS_TOKEN || !userId) {
        return { checked: false, isFollowing: false, needsConsent: false };
    }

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
        return { checked: true, isFollowing, needsConsent: false };
    } catch (err) {
        const errCode = err.response && err.response.data && err.response.data.error ? err.response.data.error.code : null;
        console.warn('[FOLLOW CHECK WARNING]', err.response ? JSON.stringify(err.response.data) : err.message);
        return {
            checked: false,
            isFollowing: false,
            needsConsent: errCode === 230
        };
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

// Coupon bhejne aur users-history.json mein record save karne ka helper
async function deliverCouponToUser({
    webhookAccountId,
    recipientId,
    commentId = null,
    mediaId,
    rawCommentText,
    matchedKeyword,
    language,
    couponCode,
    customDmMessage,
    reelUrl,
    followCheck,
    skipHistorySave = false
}) {
    const baseDmText = customDmMessage
        ? customDmMessage
        : `Namaste! Aapke "${matchedKeyword}" comment ke liye aapka coupon code hai:`;

    let dmText = await localizeDmMessage(baseDmText, language);

    if (couponCode && !dmText.toUpperCase().includes(couponCode.toUpperCase())) {
        dmText = `${dmText}\n\nCoupon Code: ${couponCode}`;
    }

    await sendInstagramMessage(webhookAccountId, recipientId, dmText, commentId);

    if (!skipHistorySave) {
        await recordUserComment({
            commenterId: recipientId || null,
            commentId: commentId || null,
            mediaId,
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
}

// 2. Webhook Event Handler
app.post('/webhook', async (req, res) => {
    const body = req.body;

    console.log('Incoming Webhook Payload:', JSON.stringify(body, null, 2));

    if (body && body.sample) {
        return res.status(200).send('TEST_EVENT_RECEIVED');
    }

    try {
        if (body && body.object === 'instagram') {
            for (const entry of (body.entry || [])) {
                const webhookAccountId = entry.id;

                const changes = entry.changes || [];
                for (const change of changes) {
                    if (change.field === 'comments' && change.value) {
                        const commentId = change.value.id;
                        const rawCommentText = String(change.value.text || '').trim();
                        const commenterId = change.value.from ? change.value.from.id : null;
                        const incomingMediaId = change.value.media ? String(change.value.media.id).trim() : null;

                        if (commenterId && commenterId === (ENV_INSTAGRAM_ACCOUNT_ID || webhookAccountId)) {
                            continue;
                        }

                        const reelSpecificRules = incomingMediaId
                            ? SAVED_REELS.filter((item) => String(item.mediaId || '').trim() === incomingMediaId)
                            : [];

                        if (reelSpecificRules.length === 0) {
                            console.log(`[SKIP] Media ID ${incomingMediaId} ke liye koi automation set nahi hai.`);
                            continue;
                        }

                        const validKeywords = reelSpecificRules
                            .map((r) => String(r.keyword || '').trim().toUpperCase())
                            .filter(Boolean);

                        const { matchedKeyword, language } = await matchCommentKeywordAndLanguage(
                            rawCommentText,
                            validKeywords
                        );

                        if (matchedKeyword && commentId) {
                            const matchedRecord = reelSpecificRules.find(
                                (item) => String(item.keyword || '').trim().toUpperCase() === matchedKeyword
                            );

                            const couponCode = (matchedRecord && matchedRecord.couponCode) || '';
                            const customDmMessage =
                                matchedRecord && matchedRecord.dmMessage ? String(matchedRecord.dmMessage).trim() : '';
                            const reelUrl = (matchedRecord && matchedRecord.reelUrl) || '';
                            const followCheck = Boolean(matchedRecord && matchedRecord.followCheck);

                            const userStatus = commenterId
                                ? await checkIfUserFollows(commenterId)
                                : { checked: false, isFollowing: false, needsConsent: false };

                            const publicReply = await generatePublicCommentReply(
                                rawCommentText,
                                matchedKeyword,
                                language,
                                userStatus.needsConsent
                            );
                            await replyToComment(commentId, publicReply);

                            // LAYER 1: Duplicate Check
                            const alreadyClaimed = USER_COMMENTS.some(
                                (item) =>
                                    String(item.commenterId || '') === String(commenterId || '') &&
                                    String(item.mediaId || '') === String(incomingMediaId || '') &&
                                    item.couponDelivered !== false
                            );

                            if (alreadyClaimed) {
                                console.log(`[DUPLICATE BLOCKED] User ${commenterId} already claimed coupon for media ${incomingMediaId}`);
                                const dupMsg = await localizeDmMessage(
                                    `Namaste! Aapko is reel ka coupon pehle hi mil chuka hai. Har user ek hi baar ye coupon le sakta hai. 😊`,
                                    language
                                );
                                await sendInstagramMessage(webhookAccountId, commenterId, dupMsg, commentId);
                                continue;
                            }

                            // LAYER 2: Follow Check ON
                            if (followCheck && commenterId && !userStatus.isFollowing) {
                                await upsertPendingClaim({
                                    userId: String(commenterId),
                                    type: 'follow',
                                    mediaId: incomingMediaId,
                                    commentId,
                                    rawCommentText,
                                    matchedKeyword,
                                    language,
                                    couponCode,
                                    customDmMessage,
                                    reelUrl,
                                    followCheck,
                                    createdAt: Date.now()
                                });

                                const promptText = userStatus.needsConsent
                                    ? `Namaste! 🌸 Apna special coupon unlock karne ke liye kripya @pinkilatestfashions.in ko follow karein aur yahan "DONE" likh kar reply karein! ✨`
                                    : `Namaste! 🌸 Ye exclusive coupon sirf hamare followers ke liye hai. Kripya pehle @pinkilatestfashions.in ko follow karein aur phir yahan "DONE" likh kar reply karein! ✨`;

                                const followMsg = await localizeDmMessage(promptText, language);
                                await sendInstagramMessage(webhookAccountId, commenterId, followMsg, commentId);
                                continue;
                            }

                            // LAYER 3: Follow Check OFF + Never DMed (#230)
                            if (!followCheck && commenterId && userStatus.needsConsent) {
                                await upsertPendingClaim({
                                    userId: String(commenterId),
                                    type: 'dm_unlock',
                                    mediaId: incomingMediaId,
                                    commentId,
                                    rawCommentText,
                                    matchedKeyword,
                                    language,
                                    couponCode,
                                    customDmMessage,
                                    reelUrl,
                                    followCheck,
                                    createdAt: Date.now()
                                });

                                await deliverCouponToUser({
                                    webhookAccountId,
                                    recipientId: commenterId,
                                    commentId,
                                    mediaId: incomingMediaId,
                                    rawCommentText,
                                    matchedKeyword,
                                    language,
                                    couponCode,
                                    customDmMessage,
                                    reelUrl,
                                    followCheck,
                                    skipHistorySave: true
                                });
                                continue;
                            }

                            // LAYER 4: Direct Coupon Delivery
                            await deliverCouponToUser({
                                webhookAccountId,
                                recipientId: commenterId,
                                commentId,
                                mediaId: incomingMediaId,
                                rawCommentText,
                                matchedKeyword,
                                language,
                                couponCode,
                                customDmMessage,
                                reelUrl,
                                followCheck
                            });
                        }
                    } else if (change.field === 'messages' && change.value) {
                        const senderId = change.value.sender ? change.value.sender.id : null;
                        if (senderId) {
                            await sendInstagramMessage(webhookAccountId, senderId, 'Namaste! Ye Test Tool ka auto-reply hai.');
                        }
                    }
                }

                // DM Messages Handler
                const messaging = entry.messaging || [];
                for (const event of messaging) {
                    if (event.message && !event.message.is_echo) {
                        const senderId = event.sender && event.sender.id;
                        if (!senderId) continue;

                        let messageText = event.message.text ? event.message.text.trim() : '';

                        if (!messageText && Array.isArray(event.message.attachments)) {
                            const audioAttachment = event.message.attachments.find(
                                (att) => att && att.type === 'audio' && att.payload && att.payload.url
                            );

                            if (audioAttachment) {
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

                        if (!messageText) continue;

                        // Pending Claims Check
                        const pendingClaim = PENDING_CLAIMS.find(
                            (item) =>
                                item &&
                                String(item.userId || '') === String(senderId) &&
                                (Date.now() - (item.createdAt || 0) < PENDING_CLAIM_TTL_MS)
                        );

                        if (pendingClaim) {
                            const alreadyClaimed = USER_COMMENTS.some(
                                (item) =>
                                    String(item.commenterId || '') === String(senderId) &&
                                    String(item.mediaId || '') === String(pendingClaim.mediaId) &&
                                    item.couponDelivered !== false
                            );

                            if (alreadyClaimed) {
                                await removePendingClaim(senderId);
                                const dupMsg = await localizeDmMessage(
                                    `Namaste! Aapko is reel ka coupon pehle hi mil chuka hai. 😊`,
                                    pendingClaim.language
                                );
                                await sendInstagramMessage(webhookAccountId, senderId, dupMsg);
                                continue;
                            }

                            if (pendingClaim.type === 'dm_unlock') {
                                console.log(`[DM UNLOCK DELIVER] Sending pending coupon to user ${senderId}`);
                                await removePendingClaim(senderId);
                                await deliverCouponToUser({
                                    webhookAccountId,
                                    recipientId: senderId,
                                    commentId: null,
                                    mediaId: pendingClaim.mediaId,
                                    rawCommentText: pendingClaim.rawCommentText,
                                    matchedKeyword: pendingClaim.matchedKeyword,
                                    language: pendingClaim.language,
                                    couponCode: pendingClaim.couponCode,
                                    customDmMessage: pendingClaim.customDmMessage,
                                    reelUrl: pendingClaim.reelUrl,
                                    followCheck: pendingClaim.followCheck
                                });
                                continue;
                            }

                            if (pendingClaim.type === 'follow' && isFollowConfirmReply(messageText)) {
                                console.log(`[2-STEP FOLLOW VERIFY] User ${senderId} replied "${messageText}"`);
                                const followStatus = await checkIfUserFollows(senderId);

                                if (followStatus.isFollowing) {
                                    await removePendingClaim(senderId);
                                    await deliverCouponToUser({
                                        webhookAccountId,
                                        recipientId: senderId,
                                        commentId: null,
                                        mediaId: pendingClaim.mediaId,
                                        rawCommentText: pendingClaim.rawCommentText,
                                        matchedKeyword: pendingClaim.matchedKeyword,
                                        language: pendingClaim.language,
                                        couponCode: pendingClaim.couponCode,
                                        customDmMessage: pendingClaim.customDmMessage,
                                        reelUrl: pendingClaim.reelUrl,
                                        followCheck: pendingClaim.followCheck
                                    });
                                    continue;
                                } else {
                                    const retryMsg = await localizeDmMessage(
                                        `Abhi aapka follow verify nahi hua hai 😊 Kripya @pinkilatestfashions.in ko follow karein aur phir niche DONE par tap karein! 🌸`,
                                        pendingClaim.language
                                    );
                                    const quickReplies = [
                                        { content_type: 'text', title: 'DONE ✅', payload: 'FOLLOW_DONE' }
                                    ];
                                    await sendInstagramMessage(webhookAccountId, senderId, retryMsg, null, quickReplies);
                                    continue;
                                }
                            }
                        }

                        // Normal AI Support + Live Product & Stock Search
                        const replyText = await getSmartReply(messageText, senderId);
                        await sendInstagramMessage(webhookAccountId, senderId, replyText);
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
    console.log('[ENV CHECK]', {
        hasAdminPassword: Boolean(ADMIN_PASSWORD),
        hasApiKey: Boolean(GROK_API_KEY),
        hasIgToken: Boolean(PAGE_ACCESS_TOKEN),
        hasWebsiteToken: Boolean(WEBSITE_GITHUB_TOKEN)
    });
    try {
        const syncRes = await syncFromGitHub();
        const products = await fetchWebsiteProducts();
        console.log('Startup GitHub sync:', JSON.stringify({ ...syncRes, productsLoaded: products.length }));
    } catch (e) {
        console.warn('Startup GitHub sync failed:', e.message);
    }
});
