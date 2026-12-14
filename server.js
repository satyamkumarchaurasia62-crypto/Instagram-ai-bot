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

const PORT = process.env.PORT || 10000;
const STORE_NAME = config.storeName || process.env.STORE_NAME || 'Pinki Latest Fashions';
const PAGE_ACCESS_TOKEN =
    process.env.INSTAGRAM_ACCESS_TOKEN ||
    process.env.PAGE_ACCESS_TOKEN ||
    config.pageAccessToken ||
    '';

// Optional protection for /p (set ADMIN_KEY in Render env if you want ?key=... or header)
const ADMIN_KEY = process.env.ADMIN_KEY || '';

// Environment variable se Instagram Business Account ID lein (agar set na ho to webhook entry.id fallback ke roop mein kaam karega)
const ENV_INSTAGRAM_ACCOUNT_ID =
    process.env.INSTAGRAM_ACCOUNT_ID ||
    process.env.IG_BUSINESS_ID ||
    config.instagramAccountId ||
    '';

// Keyword aur Coupon Code map (zaroorat ke hisaab se badal sakte hain)
const KEYWORD_COUPONS = {
    'COUPON': 'PINKI20',
    'OFFER': 'PINKI20',
    'DM': 'PINKI10',
    'PRICE': 'PINKI10'
};

// Repo mein 'Public' (ya 'public') ke andar admin.html
const PUBLIC_DIR = fs.existsSync(path.join(__dirname, 'Public'))
    ? path.join(__dirname, 'Public')
    : path.join(__dirname, 'public');

const ADMIN_HTML_PATH = path.join(PUBLIC_DIR, 'index.html');
const REELS_DATA_PATH = path.join(__dirname, 'reels-data.json');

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

app.use('/p', guardAdminPanel, express.static(PUBLIC_DIR));

app.get('/p', guardAdminPanel, (req, res) => {
    if (!fs.existsSync(ADMIN_HTML_PATH)) {
        return res.status(404).send('admin.html not found');
    }
    return res.sendFile(ADMIN_HTML_PATH);
});

app.get('/', (req, res) => {
    res.redirect('/p');
});

// Admin Panel se Reel Automation save karne ka API endpoint
app.post('/api/save-reel', guardAdminPanel, (req, res) => {
    try {
        const { reelUrl, keyword, couponCode, dmMessage, followCheck } = req.body || {};
        if (!reelUrl || !keyword || !couponCode || !dmMessage) {
            return res.status(400).json({ success: false, message: 'Sabhi fields zaroori hain!' });
        }

        const normalizedKeyword = String(keyword).trim().toUpperCase();
        const normalizedCoupon = String(couponCode).trim();

        // Runtime map update karein taaki turant kaam kare
        KEYWORD_COUPONS[normalizedKeyword] = normalizedCoupon;

        let existingReels = [];
        if (fs.existsSync(REELS_DATA_PATH)) {
            try {
                const raw = fs.readFileSync(REELS_DATA_PATH, 'utf8');
                const parsed = JSON.parse(raw);
                existingReels = Array.isArray(parsed) ? parsed : [];
            } catch (readErr) {
                existingReels = [];
            }
        }

        const entry = {
            reelUrl: String(reelUrl).trim(),
            keyword: String(keyword).trim().toLowerCase(),
            couponCode: normalizedCoupon,
            dmMessage: String(dmMessage).trim(),
            followCheck: Boolean(followCheck),
            updatedAt: new Date().toISOString()
        };

        existingReels.push(entry);
        fs.writeFileSync(REELS_DATA_PATH, JSON.stringify(existingReels, null, 2));

        return res.json({
            success: true,
            message: `Reel automation saved! Keyword "${normalizedKeyword}" -> ${normalizedCoupon}`
        });
    } catch (err) {
        console.error('Error saving reel automation:', err);
        return res.status(500).json({ success: false, message: 'Server error while saving!' });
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

// Helper function: Instagram DM / Private Reply bhejne ke liye (sahi Instagram Account ID ke saath)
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

    // Comment-to-DM ke liye recipient mein { comment_id } aur DM ke liye { id: recipientId }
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

// Helper function: Comment ke neeche public reply ("Check your DM") bhejne ke liye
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
                // Webhook payload mein entry.id aksar connected Instagram account ki ID hoti hai
                const webhookAccountId = entry.id;

                // --- Part A: Handle changes (Comments / Mentions / Test Tool format) ---
                const changes = entry.changes || [];
                for (const change of changes) {
                    console.log(`Detected change field: ${change.field}`);

                    if (change.field === 'comments' && change.value) {
                        console.log('New Comment Received:', JSON.stringify(change.value));

                        const commentId = change.value.id;
                        const commentText = (change.value.text || '').trim().toUpperCase();
                        const commenterId = change.value.from ? change.value.from.id : null;

                        // Apne hi bot/account ke comment ko ignore karein taaki loop na bane
                        if (commenterId && commenterId === (ENV_INSTAGRAM_ACCOUNT_ID || webhookAccountId)) {
                            continue;
                        }

                        // Check karein ki comment mein koi keyword match hua ya nahi
                        const matchedKeyword = Object.keys(KEYWORD_COUPONS).find((kw) =>
                            commentText.includes(kw)
                        );

                        if (matchedKeyword && commentId) {
                            const couponCode = KEYWORD_COUPONS[matchedKeyword];

                            // 1. Comment ke neeche "Check your DM" reply bhejein
                            await replyToComment(commentId, 'Check your DM');

                            // 2. User ko DM mein coupon code bhejein (comment_id ya user id ke zariye)
                            const dmText = `Namaste! Aapke "${matchedKeyword}" comment ke liye aapka coupon code hai: ${couponCode} — ${STORE_NAME}`;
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
