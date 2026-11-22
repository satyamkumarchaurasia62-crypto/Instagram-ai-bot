// server.js - Main Backend Engine for Pinki Latest Fashions Bot
const express = require('express');
const bodyParser = require('body-parser');
const fs = require('fs');
const path = require('path');
const axios = require('axios');
const STORE_CONFIG = require('./config');

const app = express();
app.use(bodyParser.json());

app.get('/admin', (req, res) => {
    res.sendFile(path.join(__dirname, 'admin.html'));
});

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

async function sendInstagramReply(recipientId, messageText, commentId) {
    const PAGE_ACCESS_TOKEN = STORE_CONFIG.accessToken;
    try {
        if (commentId) {
            await axios.post(`https://graph.facebook.com/v18.0/${commentId}/replies`, {
                message: messageText,
                access_token: PAGE_ACCESS_TOKEN
            });
            console.log("Public comment reply sent!");
        } else if (recipientId) {
            await axios.post(`https://graph.facebook.com/v18.0/me/messages`, {
                recipient: { id: recipientId },
                message: { text: messageText },
                access_token: PAGE_ACCESS_TOKEN
            });
            console.log(`DM sent to user ${recipientId}!`);
        }
    } catch (error) {
        console.error("Instagram API Error:", error.response ? error.response.data : error.message);
    }
}

// Function to get AI response using Gemini API for direct messages & FAQs
async function getAiFaqResponse(userMessage) {
    try {
        const apiKey = process.env.GEMINI_API_KEY;
        if (!apiKey) {
            return "Namaste! Welcome to Pinki Latest Fashions. How can we help you today?";
        }

        // Read FAQ / Privacy policy data
        let faqContext = "";
        const faqPath = path.join(__dirname, 'faq-data.json');
        if (fs.existsSync(faqPath)) {
            faqContext = fs.readFileSync(faqPath, 'utf8');
        }

        const prompt = `You are a helpful and polite customer support AI for "Pinki Latest Fashions". 
Here is our store information, FAQ, and privacy policy data:
${faqContext}

User message: "${userMessage}"

Please answer the user's question politely and accurately based on the store data above. Keep it concise, friendly, and helpful for Instagram chat.`;

        const response = await axios.post(`https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash:generateContent?key=${apiKey}`, {
            contents: [{
                parts: [{ text: prompt }]
            }]
        });

        const replyText = response.data?.candidates?.[0]?.content?.parts?.[0]?.text;
        return replyText || "Namaste! Welcome to Pinki Latest Fashions. How can we help you today?";
    } catch (err) {
        console.log("Gemini AI Error:", err.message);
        return "Namaste! Welcome to Pinki Latest Fashions. How can we help you today?";
    }
}

app.get('/webhook', (req, res) => {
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
            // 1. Handle Comments webhook events
            const changes = entry.changes || [];
            for (const change of changes) {
                if (change.field === 'comments') {
                    const commentText = change.value.text.trim().toLowerCase();
                    const reelId = change.value.media.id;
                    const userId = change.value.from.id;
                    const commentId = change.value.id;

                    const reelsFilePath = path.join(__dirname, 'reels-data.json');
                    if (fs.existsSync(reelsFilePath)) {
                        const reels = JSON.parse(fs.readFileSync(reelsFilePath, 'utf8'));
                        const matchedReel = reels.find(r => r.reelId === reelId && r.keyword === commentText);

                        if (matchedReel) {
                            const usersFilePath = path.join(__dirname, 'users-history.json');
                            let usersHistory = fs.existsSync(usersFilePath) ? JSON.parse(fs.readFileSync(usersFilePath, 'utf8')) : [];

                            if (usersHistory.includes(userId)) {
                                console.log(`User ${userId} already claimed.`);
                            } else {
                                await sendInstagramReply(null, STORE_CONFIG.publicCommentReply, commentId);
                                await sendInstagramReply(userId, matchedReel.dmMessage, null);

                                usersHistory.push(userId);
                                fs.writeFileSync(usersFilePath, JSON.stringify(usersHistory, null, 2));
                            }
                        }
                    }
                }
            }

            // 2. Handle Direct Messages (DMs) webhook events with Welcome + AI check
            const messaging = entry.messaging || [];
            for (const event of messaging) {
                if (event.message && event.message.text && !event.message.is_echo) {
                    const senderId = event.sender.id;
                    const messageText = event.message.text.trim();
                    const lowerMsg = messageText.toLowerCase();

                    console.log(`Received DM from ${senderId}: ${messageText}`);

                    // Agar user ne sirf hi, hello ya aam greetings bheji hai
                    if (["hi", "hello", "hey", "hii", "namaste", "start"].includes(lowerMsg)) {
                        const welcomeReply = "Namaste! 🙏 Welcome to Pinki Latest Fashions. Ab main aapki kya sahayata kar sakta hoon?";
                        await sendInstagramReply(senderId, welcomeReply, null);
                    } else {
                        // Agar koi sawal ya query hai toh Gemini AI aur FAQ data se answer generate karo
                        const aiReply = await getAiFaqResponse(messageText);
                        await sendInstagramReply(senderId, aiReply, null);
                    }
                }
            }
        }
        res.status(200).send('EVENT_RECEIVED');
    } else {
        res.sendStatus(404);
    }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
    console.log(`Pinki Bot Server is running on port ${PORT}`);
});
