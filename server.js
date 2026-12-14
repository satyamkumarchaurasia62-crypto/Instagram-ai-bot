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

// Static site se Render server par fetch karne ke liye CORS headers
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
const STORE_NAME = config.storeName || process.env.STORE_NAME || 'Pinki Latest Fashions';
const PAGE_ACCESS_TOKEN =
    process.env.INSTAGRAM_ACCESS_TOKEN ||
    process.env.PAGE_ACCESS_TOKEN ||
    config.pageAccessToken ||
    '';

// Optional protection for admin routes (set ADMIN_KEY in Render env if needed)
const ADMIN_KEY = process.env.ADMIN_KEY || '';

// Environment variable se Instagram Business Account ID lein
const ENV_INSTAGRAM_ACCOUNT_ID =
    process.env.INSTAGRAM_ACCOUNT_ID ||
    process.env.IG_BUSINESS_ID ||
    config.instagramAccountId ||
    '';

// Default Keyword aur Coupon Code map
const KEYWORD_COUPONS = {
    'COUPON': 'PINKI20',
    'OFFER': 'PINKI20',
    'DM': 'PINKI10',
    'PRICE': 'PINKI10'
};

let SAVED_REELS = [];
const REELS_DATA_PATH = path.join(__dirname, 'reels-data.json');

// Startup par reels-data.json se saved records aur keywords load karein
if (fs.existsSync(REELS_DATA_PATH)) {
    try {
        const raw = fs.readFileSync(REELS_DATA_PATH, 'utf8');
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
            SAVED_REELS = parsed;
            for (const item of SAVED_REELS) {
                if (item.keyword && item.couponCode) {
                    KEYWORD_COUPONS[String(item.keyword).trim().toUpperCase()] = String(item.couponCode).trim();
                }
            }
        }
    } catch (err) {
        console.warn('Could not read reels-data.json on startup:', err.message);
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

// Admin index.html ka path dhoondhna (Public/index.html, public/index.html, ya root index.html)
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

// Static site / admin panel se Reel Automation save karne ka route
app.post('/api/save-reel', guardAdminPanel, (req, res) => {
    try {
        const { reelUrl, keyword, couponCode, dmMessage, followCheck } = req.body || {};
        if (!reelUrl || !keyword || !couponCode || !dmMessage) {
            return res.status(400).json({
                success: false,
                message: 'Reel URL, Keyword, Coupon Code aur DM Message zaroori hain!'
            });
        }

        const upperKeyword = String(keyword).trim().toUpperCase();
        const cleanCoupon = String(couponCode).trim();

        const record = {
            reelUrl: String(reelUrl).trim(),
            keyword: String(keyword).trim().toLowerCase(),
            couponCode: cleanCoupon,
            dmMessage: String(dmMessage).trim(),
            followCheck: Boolean(followCheck),
            savedAt: new Date().toISOString()
        };

        const existingIndex = SAVED_REELS.findIndex(
            (item) => String(item.keyword || '').toLowerCase() === record.keyword
        );

        if (existingIndex >= 0) {
            SAVED_REELS[existingIndex] = record;
        } else {
            SAVED_REELS.push(record);
        }

        KEYWORD_COUPONS[upperKeyword] = cleanCoupon;

        try {
            fs.writeFileSync(REELS_DATA_PATH, JSON.stringify(SAVED_REELS, null, 2));
        } catch (fileErr) {
            console.warn('File write warning:', fileErr.message);
        }

        return res.json({
            success: true,
            message: `Server mein save ho gaya: "${upperKeyword}" -> ${cleanCoupon}`,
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

// Server par save hua data dekhne ke liye route
app.get('/api/reels', guardAdminPanel, (req, res) => {
    res.json({
        success: true,
        keywords: KEYWORD_COUPONS,
        reels: SAVED_REELS
    });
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

// Helper function: Instagram DM / Private Reply bhejne ke liye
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

// Helper function: Comment ke neeche public reply bhejne ke liye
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

                // --- Part A: Handle changes (Comments / Messages via changes) ---
                const changes = entry.changes || [];
                for (const change of changes) {
                    console.log(`Detected change field: ${change.field}`);

                    if (change.field === 'comments' && change.value) {
                        console.log('New Comment Received:', JSON.stringify(change.value));

                        const commentId = change.value.id;
                        const commentText = (change.value.text || '').trim().toUpperCase();
                        const commenterId = change.value.from ? change.value.from.id : null;

                        if (commenterId && commenterId === (ENV_INSTAGRAM_ACCOUNT_ID || webhookAccountId)) {
                            continue;
                        }

                        const matchedKeyword = Object.keys(KEYWORD_COUPONS).find((kw) =>
                            commentText.includes(kw)
                        );

                        if (matchedKeyword && commentId) {
                            const matchedRecord = SAVED_REELS.find(
                                (item) => String(item.keyword || '').trim().toUpperCase() === matchedKeyword
                            );
                            const couponCode =
                                (matchedRecord && matchedRecord.couponCode) || KEYWORD_COUPONS[matchedKeyword];

                            await replyToComment(commentId, 'Check your DM');

                            const dmText =
                                (matchedRecord && matchedRecord.dmMessage)
                                    ? `${matchedRecord.dmMessage} (Coupon: ${couponCode})`
                                    : `Namaste! Aapke "${matchedKeyword}" comment ke liye aapka coupon code hai: ${couponCode} — ${STORE_NAME}`;

                            await sendInstagramMessage(webhookAccountId, commenterId, dmText, commentId);
                        }
                    } else if (change.field === 'messages' && change.value) {
                        console.log('New Message via changes:', JSON.stringify(change.value));

                        const senderId = change.value.sender ? change.value.sender.id : null;
                        if (senderId) {
                            await sendInstagramMessage(webhookAccountId, senderId, 'Namaste! Ye Test Tool ka auto-reply hai.');
                        }
                    }
                }

                // --- Part B: Handle messaging (Classic DM format from Real Users) ---
                const messaging = entry.messaging || [];
                for (const event of messaging) {
                    if (event.message && event.message.text && !event.message.is_echo) {
                        const senderId = event.sender && event.sender.id;
                        const messageText = event.message.text.trim();
                        if (senderId && messageText) {
                            console.log(`Received DM from ${senderId}: ${messageText}`);
                            const replyText = `Aapne bola: "${messageText}". Main ${STORE_NAME} ka Bot hoon, jaldi hi aapko poori details deta hoon!`;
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

app.listen(PORT, () => {
    console.log(`Pinki Bot Server is running on port ${PORT}`);
});
