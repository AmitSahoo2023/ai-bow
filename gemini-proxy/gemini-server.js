// gemini-server.js
const express = require('express');
const app = express();
app.use(express.json());

app.post('/api/ai-summary', async (req, res) => {
  const { prompt } = req.body;
  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${process.env.GEMINI_API_KEY}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }]
      })
    }
  );
  const data = await response.json();
  res.json(data);
});

app.listen(3001, () => console.log('Gemini proxy running on 3001'));