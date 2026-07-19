const express = require('express');
const fetch = require('node-fetch');
const app = express();
app.use(express.json());

app.post('/api/jira-search', async (req, res) => {
  const { jql } = req.body;
  const jiraRes = await fetch(
    `${process.env.JIRA_BASE_URL}/rest/api/3/search?jql=${encodeURIComponent(jql)}`,
    {
      headers: {
        'Authorization': `Basic ${Buffer.from(
          `${process.env.JIRA_EMAIL}:${process.env.JIRA_API_TOKEN}`
        ).toString('base64')}`,
        'Accept': 'application/json'
      }
    }
  );
  const data = await jiraRes.json();
  res.json(data);
});

app.listen(3000, () => console.log('Jira proxy running on 3000'));