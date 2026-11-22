const express = require('express');
const bodyParser = require('body-parser');
const fs = require('fs');
const path = require('path');

const app = express(); // यह लाइन सबसे ऊपर होना जरूरी है!
app.use(bodyParser.json());

const PORT = process.env.PORT || 10000;

// 1. Webhook Verification (GET Endpoint for Meta Setup)
app.get('/webhook', (req, res) => {
    const VERIFY_TOKEN = process.env.VERIFY_TOKEN || "pinkibotverify123"; // अपना वेरीफाई टोकन यहाँ चेक कर लेना

    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];

    if (mode && token) {
        if (mode === 'subscribe' && token === VERIFY_TOKEN) {
            console.log('WEBHOOK_VERIFIED');
            res.status(200).send(challenge);
        } else {
            res.sendStatus(403);
        }
    } else {
        res.sendStatus(400);
    }
});

// 2. Webhook Event Handler (POST Endpoint for Messages & Comments)
app.post('/webhook', async (req, res) => {
    const body = req.body;
    
    // हर छोटे-बड़े पेलोड को Render के लॉक्स में साफ़ छापने के लिए
    console.log("Incoming Webhook Payload:", JSON.stringify(body, null, 2));

    // मेटा के Test बटन वाले सैंपल डेटा को तुरंत हैंडल करने के लिए
    if (body.sample) {
        console.log("Meta Test Webhook Received Successfully!");
        return res.status(200).send('TEST_EVENT_RECEIVED');
    }

    try {
        if (body.object === 'instagram') {
            for (const entry of (body.entry || [])) {
                
                // --- Part A: Handle changes (Comments / Mentions / New API format) ---
                const changes = entry.changes || [];
                for (const change of changes) {
                    console.log(`Detected change field: ${change.field}`);
                    
                    if (change.field === 'comments' && change.value) {
                        console.log("New Comment Received:", JSON.stringify(change.value));
                    } 
                    else if (change.field === 'messages' && change.value) {
                        console.log("New Message via changes:", JSON.stringify(change.value));
                    }
                }

                // --- Part B: Handle messaging (Classic DM format) ---
                const messaging = entry.messaging || [];
                for (const event of messaging) {
                    if (event.message && event.message.text && !event.message.is_echo) {
                        const senderId = event.sender.id;
                        const messageText = event.message.text.trim();
                        console.log(`Received DM from ${senderId}: ${messageText}`);
                    }
                }
            }
            return res.status(200).send('EVENT_RECEIVED');
        } else {
            return res.sendStatus(404);
        }
    } catch (err) {
        console.error("Error processing webhook:", err);
        return res.status(500).send('Internal Server Error');
    }
});

app.listen(PORT, () => {
    console.log(`Pinki Bot Server is running on port ${PORT}`);
});
