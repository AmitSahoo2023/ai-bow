// meeting-agent.js
const express = require('express');
const app = express();
app.use(express.json());

const TENANT_ID = process.env.AZURE_TENANT_ID;
const CLIENT_ID = process.env.AZURE_CLIENT_ID;
const CLIENT_SECRET = process.env.AZURE_CLIENT_SECRET;
const GEMINI_KEY = process.env.GEMINI_API_KEY;

let cachedToken = null, tokenExpiry = 0;

async function getGraphToken() {
  if (cachedToken && Date.now() < tokenExpiry) return cachedToken;
  const res = await fetch(`https://login.microsoftonline.com/${TENANT_ID}/oauth2/v2.0/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
      scope: 'https://graph.microsoft.com/.default',
      grant_type: 'client_credentials'
    })
  });
  const data = await res.json();
  cachedToken = data.access_token;
  tokenExpiry = Date.now() + (data.expires_in - 60) * 1000;
  return cachedToken;
}

// Step 1: find meetings that ended in the last poll window for a given user
async function getRecentlyEndedMeetings(userEmail) {
  const token = await getGraphToken();
  const now = new Date();
  const windowStart = new Date(now - 30 * 60 * 1000).toISOString(); // last 30 min
  const res = await fetch(
    `https://graph.microsoft.com/v1.0/users/${userEmail}/calendarView?startDateTime=${windowStart}&endDateTime=${now.toISOString()}`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  const data = await res.json();
  return (data.value || []).filter(e => e.isOnlineMeeting && e.onlineMeeting?.joinUrl);
}

// Step 2: resolve calendar event -> actual online meeting ID
async function resolveMeetingId(userEmail, joinUrl) {
  const token = await getGraphToken();
  const res = await fetch(
    `https://graph.microsoft.com/v1.0/users/${userEmail}/onlineMeetings?$filter=JoinWebUrl eq '${encodeURIComponent(joinUrl)}'`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  const data = await res.json();
  return data.value?.[0]?.id;
}

// Step 3: fetch transcript once meeting has one available
async function getTranscript(userEmail, meetingId) {
  const token = await getGraphToken();
  const listRes = await fetch(
    `https://graph.microsoft.com/v1.0/users/${userEmail}/onlineMeetings/${meetingId}/transcripts`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  const list = await listRes.json();
  const transcriptId = list.value?.[0]?.id;
  if (!transcriptId) return null;

  const contentRes = await fetch(
    `https://graph.microsoft.com/v1.0/users/${userEmail}/onlineMeetings/${meetingId}/transcripts/${transcriptId}/content?$format=text/vtt`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  return contentRes.text(); // VTT transcript text
}

// Step 4: Gemini — minutes + action items
async function generateMinutesAndTasks(meetingTitle, transcriptText, userEmail) {
  const prompt = `Below is a meeting transcript (VTT format) from a meeting titled "${meetingTitle}".
Produce JSON with this exact shape, no markdown:
{
  "minutes": "concise 5-8 sentence summary of what was discussed and decided",
  "actionItems": [
    {"title": "short task title", "assignedTo": "name or 'unclear' if not stated", "context": "why this task matters", "urgency": "red|amber|neutral"}
  ]
}
Only extract action items clearly assigned or implied for ${userEmail}. Ignore items assigned to others unless ${userEmail} is explicitly a collaborator.

Transcript:
${transcriptText.slice(0, 30000)}`;

  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${GEMINI_KEY}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { responseMimeType: "application/json" }
      })
    }
  );
  const data = await res.json();
  const text = data.candidates?.[0]?.content?.parts?.[0]?.text || '{"minutes":"","actionItems":[]}';
  return JSON.parse(text);
}

// In-memory store of derived tasks per user (swap for a real DB in production)
const meetingTaskStore = new Map(); // userEmail -> [{id, title, ...}]
const minutesStore = new Map();     // userEmail -> [{meetingTitle, minutes, date}]

async function processUserMeetings(userEmail) {
  const meetings = await getRecentlyEndedMeetings(userEmail);
  for (const meeting of meetings) {
    const meetingId = await resolveMeetingId(userEmail, meeting.onlineMeeting.joinUrl);
    if (!meetingId) continue;
    const transcript = await getTranscript(userEmail, meetingId);
    if (!transcript) continue; // transcription wasn't enabled for this meeting

    const { minutes, actionItems } = await generateMinutesAndTasks(meeting.subject, transcript, userEmail);

    const existing = meetingTaskStore.get(userEmail) || [];
    const newTasks = actionItems.map((a, i) => ({
      id: `MTG-${meetingId.slice(0,6)}-${i}`,
      urgency: a.urgency || 'neutral',
      src: 'meeting',
      tag: 'MEETING',
      title: a.title,
      sub: `From "${meeting.subject}" · assigned: ${a.assignedTo}`,
      why: a.context
    }));
    meetingTaskStore.set(userEmail, [...existing, ...newTasks]);

    const minutesList = minutesStore.get(userEmail) || [];
    minutesList.unshift({ meetingTitle: meeting.subject, minutes, date: new Date().toISOString() });
    minutesStore.set(userEmail, minutesList.slice(0, 20)); // keep last 20
  }
}

// Endpoint the frontend calls to get meeting-derived tasks + minutes
app.get('/api/meeting-tasks/:userEmail', (req, res) => {
  res.json({
    tasks: meetingTaskStore.get(req.params.userEmail) || [],
    minutes: minutesStore.get(req.params.userEmail) || []
  });
});

// Manual trigger for testing/on-demand refresh
app.post('/api/meeting-tasks/:userEmail/refresh', async (req, res) => {
  await processUserMeetings(req.params.userEmail);
  res.json({ status: 'processed' });
});

// Scheduled polling — every 15 min, process all known users
const USER_LIST = (process.env.MONITORED_USERS || '').split(',').filter(Boolean);
setInterval(async () => {
  for (const email of USER_LIST) {
    try { await processUserMeetings(email); }
    catch (e) { console.error(`Meeting processing failed for ${email}:`, e.message); }
  }
}, 15 * 60 * 1000);

app.listen(3002, () => console.log('Meeting agent running on 3002'));