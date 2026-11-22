// server.js - Main Backend Engine for Pinki Latest Fashions Bot
const express = require('express');
const bodyParser = require('body-parser');
const fs = require('fs');
const path = require('path');
const axios = require('axios'); // Instagram API ko request bhejne ke liye
const STORE_CONFIG = require('./config') // ya apni config file ka naam

const app = express();
app.use(bodyParser.json());

// 1. Admin Panel serve karne ke liye route
app.get('/admin', (req, res) => {
    res.sendFile(path.join(__dirname, 'admin.html'));
});

// 2. Reels Data save karne ka API route (Jab admin form submit karega)
app.post('/api/save-reel', (req, res) => {
    const newReel = req.body;
    const filePath = path.join(__dirname, 'reels-data.json');

    let reels = [];
    if (fs.existsSync(filePath)) {
        const fileData = fs.readFileSync(filePath, 'utf8');
        reels = fileData ? JSON.parse(fileData) : [];
    }

    reels.push(newReel);
    fs.writeFileSync(filePath, JSON.stringify(reels, null, 2));

    res.json({ success: true, message: "Reel automation saved successfully!" });
});

// Instagram ko actual message/reply bhejne ke liye helper function
async function sendInstagramReply(recipientId, messageText, commentId) {
    const PAGE_ACCESS_TOKEN = STORE_CONFIG.accessToken; // .env aur config.js se secure token aayega
    
    try {
        // 1. Agar comment par public reply bhejna hai
        if (commentId) {
            await axios.post(`https://graph.facebook.com/v18.0/${commentId}/replies`, {
                message: messageText,
                access_token: PAGE_ACCESS_TOKEN
            });
            console.log("Public comment reply bhej diya!");
        } 
        // 2. Agar user ko DM bhejna hai (jaise Coupon Code)
        else if (recipientId) {
            await axios.post(`https://graph.facebook.com/v18.0/me/messages`, {
                recipient: { id: recipientId },
                message: { text: messageText },
                access_token: PAGE_ACCESS_TOKEN
            });
            console.log(`DM bhej diya user ${recipientId} ko!`);
        }
    } catch (error) {
        console.error("Instagram API Error:", error.response ? error.response.data : error.message);
    }
}

// 3. Instagram Webhook (Jahan Instagram comments aur DMs aayenge)
app.get('/webhook', (req, res) => {
    // Meta Webhook Verification ke liye
    const VERIFY_TOKEN = "pinkilatestfashions_token";
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];

    if (mode && token === VERIFY_TOKEN) {
        res.status(200).send(challenge);
    } else {
        res.sendStatus(403);
    }
});

app.post('/webhook', async (req, res) => {
    const body = req.body;

    if (body.object === 'instagram') {
        for (const entry of body.entry) {
            const changes = entry.changes || [];
            for (const change of changes) {
                if (change.field === 'comments') {
                    const commentText = change.value.text.trim().toLowerCase();
                    const reelId = change.value.media.id;
                    const userId = change.value.from.id;
                    const commentId = change.value.id;

                    // Reels-data.json se check karo ki ye keyword kisi reel ke liye hai ya nahi
                    const reelsFilePath = path.join(__dirname, 'reels-data.json');
                    if (fs.existsSync(reelsFilePath)) {
                        const reels = JSON.parse(fs.readFileSync(reelsFilePath, 'utf8'));
                        const matchedReel = reels.find(r => r.reelId === reelId && r.keyword === commentText);

                        if (matchedReel) {
                            // Check karo ki user pehle coupon le chuka hai ya nahi (Anti-spam / One-time reward)
                            const usersFilePath = path.join(__dirname, 'users-history.json');
                            let usersHistory = fs.existsSync(usersFilePath) ? JSON.parse(fs.readFileSync(usersFilePath, 'utf8')) : [];

                            if (usersHistory.includes(userId)) {
                                console.log(`User ${userId} already claimed the coupon.`);
                            } else {
                                // 1. Public Comment Reply bhejo
                                await sendInstagramReply(null, STORE_CONFIG.publicCommentReply, commentId);

                                // 2. Direct DM bhejo (Coupon Code)
                                await sendInstagramReply(userId, matchedReel.dmMessage, null);

                                // 3. User ko history mein save kar lo taaki dubara reward na mile
                                usersHistory.push(userId);
                                fs.writeFileSync(usersFilePath, JSON.stringify(usersHistory, null, 2));
                            }
                        }
                    }
                }
            }
        }
        res.status(200).send('EVENT_RECEIVED');
    } else {
        res.sendStatus(404);
    }
});

// Server Start karo
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
    console.log(`Pinki Bot Server is running on port ${PORT}`);
});
