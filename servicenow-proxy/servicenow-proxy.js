// servicenow-proxy.js
const express = require('express');
const app = express();
app.use(express.json());

const SNOW_INSTANCE = process.env.SNOW_INSTANCE; // e.g. https://yourbank.service-now.com
const SNOW_USER = process.env.SNOW_USER;
const SNOW_PASSWORD = process.env.SNOW_PASSWORD;

function authHeader() {
  return 'Basic ' + Buffer.from(`${SNOW_USER}:${SNOW_PASSWORD}`).toString('base64');
}

async function queryTable(table, query, fields) {
  const url = `${SNOW_INSTANCE}/api/now/table/${table}` +
    `?sysparm_query=${encodeURIComponent(query)}` +
    `&sysparm_fields=${fields}` +
    `&sysparm_limit=25`;
  const res = await fetch(url, {
    headers: { Authorization: authHeader(), Accept: 'application/json' }
  });
  if (!res.ok) throw new Error(`ServiceNow ${table} query failed: HTTP ${res.status}`);
  const data = await res.json();
  return data.result || [];
}

// Change tickets assigned to or affecting a user
app.get('/api/snow/changes/:userEmail', async (req, res) => {
  try {
    const email = req.params.userEmail;
    const changes = await queryTable(
      'change_request',
      `assigned_to.email=${email}^ORrequested_by.email=${email}^active=true`,
      'number,short_description,state,priority,risk,start_date,end_date,sys_updated_on'
    );
    res.json({ changes });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Incident tickets assigned to a user
app.get('/api/snow/incidents/:userEmail', async (req, res) => {
  try {
    const email = req.params.userEmail;
    const incidents = await queryTable(
      'incident',
      `assigned_to.email=${email}^active=true`,
      'number,short_description,state,priority,severity,opened_at,sys_updated_on'
    );
    res.json({ incidents });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// SDLC controls / compliance tasks — confirm actual table name with your ServiceNow admin
app.get('/api/snow/sdlc-controls/:userEmail', async (req, res) => {
  try {
    const email = req.params.userEmail;
    const controls = await queryTable(
      'u_sdlc_control', // <-- replace with your org's actual table
      `assigned_to.email=${email}^active=true`,
      'number,short_description,state,due_date,control_type,sys_updated_on'
    );
    res.json({ controls });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.listen(3003, () => console.log('ServiceNow proxy running on 3003'));