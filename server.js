const express = require('express');
const bodyParser = require('body-parser');
const axios = require('axios'); // API call karne ke liye axios zaroori hai

const app = express();
app.use(bodyParser.json());

const PORT = process.env.PORT || 10000;
const PAGE_ACCESS_TOKEN = process.env.FACEBOOK_PAGE_ACCESS_TOKEN;

// 1. Webhook Verification (GET Endpoint for Meta Setup)
app.get('/webhook', (req, res) => {
    const VERIFY_TOKEN = process.env.VERIFY_TOKEN || "pinkibotverify123";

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

// Helper function: Instagram par message ya reply bhejne ke liye
async function sendInstagramMessage(recipientId, responseMessage) {
    try {
        await axios.post(`https://graph.facebook.com/v19.0/me/messages`, {
            recipient: { id: recipientId },
            message: { text: responseMessage },
            access_token: PAGE_ACCESS_TOKEN
        });
        console.log(`Reply sent successfully to ${recipientId}`);
    } catch (error) {
        console.error("Error sending reply:", error.response ? error.response.data : error.message);
    }
}

// 2. Webhook Event Handler (POST Endpoint for Messages & Comments)
app.post('/webhook', async (req, res) => {
    const body = req.body;
    
    console.log("Incoming Webhook Payload:", JSON.stringify(body, null, 2));

    if (body.sample) {
        console.log("Meta Test Webhook Received Successfully!");
        return res.status(200).send('TEST_EVENT_RECEIVED');
    }

    try {
        if (body.object === 'instagram') {
            for (const entry of (body.entry || [])) {
                
                // --- Part A: Handle changes (Comments / Mentions / Test Tool format) ---
                const changes = entry.changes || [];
                for (const change of changes) {
                    console.log(`Detected change field: ${change.field}`);
                    
                    if (change.field === 'comments' && change.value) {
                        console.log("New Comment Received:", JSON.stringify(change.value));
                    } 
                    else if (change.field === 'messages' && change.value) {
                        console.log("New Message via changes:", JSON.stringify(change.value));
                        
                        // Yahan agar test tool se data aaya hai aur sender id milti hai toh reply bhej sakte hain
                        const senderId = change.value.sender ? change.value.sender.id : null;
                        if (senderId) {
                            await sendInstagramMessage(senderId, "Namaste! Ye Test Tool ka auto-reply hai.");
                        }
                    }
                }

                // --- Part B: Handle messaging (Classic DM format from Real Users) ---
                const messaging = entry.messaging || [];
                for (const event of messaging) {
                    if (event.message && event.message.text && !event.message.is_echo) {
                        const senderId = event.sender.id;
                        const messageText = event.message.text.trim();
                        console.log(`Received DM from ${senderId}: ${messageText}`);

                        // Yahan user ke message ke mutabiq auto-reply bhej rahe hain
                        let replyText = `Aapne bola: "${messageText}". Main Pinki Bot hoon, jaldi hi aapko poori details deta hoon!`;
                        await sendInstagramMessage(senderId, replyText);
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
