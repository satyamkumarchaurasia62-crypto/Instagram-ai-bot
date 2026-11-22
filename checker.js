const fs = require('fs');

// रील्स और यूजर हिस्ट्री को चेक करने का लॉजिक
function checkInstagramInteraction(incomingComment, username, reelUrl) {
    // 1. reels-data.json से डेटा लोड करना
    const reelsData = JSON.parse(fs.readFileSync('./reels-data.json', 'utf8'));
    
    // 2. चेक करना कि क्या रील्स URL और कीवर्ड मैच कर रहा है
    const matchedReel = reelsData.find(item => 
        item.reelUrl.trim() === reelUrl.trim() && 
        item.keyword.toLowerCase() === incomingComment.toLowerCase().trim()
    );

    if (!matchedReel) {
        return { status: false, message: "Keyword ya Reel match nahi hui!" };
    }

    // 3. users-history.json से चेक करना कि यूजर पहले कूपन क्लेम तो नहीं कर चुका
    const usersHistory = JSON.parse(fs.readFileSync('./users-history.json', 'utf8'));
    const alreadyClaimed = usersHistory.find(user => 
        user.username === username && user.reelUrl === reelUrl
    );

    if (alreadyClaimed) {
        return { status: false, message: "Aap pehle hi coupon claim kar chuke hain!" };
    }

    // 4. सब कुछ सही मिलने पर आगे का डेटा भेजना
    return { 
        status: true, 
        matchedData: matchedReel, 
        message: "Validation successful! DM bheजा जा सकता है।" 
    };
}

module.exports = checkInstagramInteraction;
