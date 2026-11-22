app.post('/webhook', async (req, res) => {
    const body = req.body;
    
    // सबसे पहले जो भी डेटा मेटा से आ रहा है उसे लॉग में प्रिंट करें
    console.log("Incoming Webhook Payload:", JSON.stringify(body, null, 2));

    // मेटा के Test बटन वाले सैंपल डेटा को हैंडल करने के लिए
    if (body.sample) {
        console.log("Meta Test Webhook Received Successfully!");
        return res.status(200).send('TEST_EVENT_RECEIVED');
    }

    if (body.object === 'instagram') {
        for (const entry of body.entry) {
            // 1. Handle Comments & Messages via 'changes' (New Instagram API format)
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
                } else if (change.field === 'messages' && change.value?.message?.text) {
                    const senderId = change.value.sender.id;
                    const messageText = change.value.message.text.trim();
                    const lowerMsg = messageText.toLowerCase();

                    console.log(`Received DM (via changes) from ${senderId}: ${messageText}`);

                    if (["hi", "hello", "hey", "hii", "namaste", "start"].includes(lowerMsg)) {
                        const welcomeReply = "Namaste! 🙏 Welcome to Pinki Latest Fashions. Ab main aapki kya sahayata kar sakta hoon?";
                        await sendInstagramReply(senderId, welcomeReply, null);
                    } else {
                        const aiReply = await getAiFaqResponse(messageText);
                        await sendInstagramReply(senderId, aiReply, null);
                    }
                }
            }

            // 2. Handle Direct Messages (DMs) via 'messaging' (Classic format)
            const messaging = entry.messaging || [];
            for (const event of messaging) {
                if (event.message && event.message.text && !event.message.is_echo) {
                    const senderId = event.sender.id;
                    const messageText = event.message.text.trim();
                    const lowerMsg = messageText.toLowerCase();

                    console.log(`Received DM (via messaging) from ${senderId}: ${messageText}`);

                    if (["hi", "hello", "hey", "hii", "namaste", "start"].includes(lowerMsg)) {
                        const welcomeReply = "Namaste! 🙏 Welcome to Pinki Latest Fashions. Ab main aapki kya sahayata kar sakta hoon?";
                        await sendInstagramReply(senderId, welcomeReply, null);
                    } else {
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
