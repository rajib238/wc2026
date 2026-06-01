const express = require('express');
const bodyParser = require('body-parser');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const { Pool } = require('pg');

const app = express();

// PostgreSQL connection (Render provides DATABASE_URL)
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false }
});

// Helpers
async function query(sql, params = []) {
  const result = await pool.query(sql, params);
  return result.rows;
}

async function queryOne(sql, params = []) {
  const result = await pool.query(sql, params);
  return result.rows[0];
}

// Middleware
app.use(bodyParser.urlencoded({ extended: false }));
app.use(session({
  secret: 'worldcup2026-secret',
  resave: false,
  saveUninitialized: false
}));

const baseStyles = `
  <style>
    body { font-family: system-ui, sans-serif; margin: 10px; max-width: 900px; }
    table { border-collapse: collapse; width: 100%; margin-top: 1rem; display: block; overflow-x: auto; }
    th, td { border: 1px solid #ddd; padding: 8px; text-align: center; white-space: nowrap; }
    input[type="number"], input[type="email"], input[type="password"] {
      padding: 6px; font-size: 1rem; width: 80px;
    }
    input[type="submit"], button {
      padding: 8px 14px; border-radius: 6px;
      border: 1px solid #2563eb; background: #2563eb;
      color: white; cursor: pointer; font-size: 1rem;
    }
    .nav a { margin-right: 10px; }
  </style>
`;

function requireLogin(req, res, next) {
  if (!req.session.userId) return res.redirect('/login');
  next();
}

// ----------------------
// ROUTES
// ----------------------

app.get('/login', (req, res) => {
  res.send(`
    <html><head>${baseStyles}</head>
    <body>
      <h1>Login</h1>
      <form method="POST" action="/login">
        <div><input name="email" type="email" placeholder="Email" required /></div>
        <div><input name="password" type="password" placeholder="Password" required /></div>
        <div><input type="submit" value="Login" /></div>
      </form>
    </body></html>
  `);
});

app.post('/login', async (req, res) => {
  const { email, password } = req.body;
  const user = await queryOne(`SELECT * FROM users WHERE email = $1`, [email]);

  if (!user || !bcrypt.compareSync(password, user.password_hash)) {
    return res.send("Invalid email or password");
  }

  req.session.userId = user.id;
  res.redirect('/me/matches');
});

app.get('/logout', (req, res) => {
  req.session.destroy(() => res.redirect('/login'));
});

app.get("/", (req, res) => res.redirect("/login"));

app.get("/me/matches", requireLogin, async (req, res) => {
  const uid = req.session.userId;
  const user = await queryOne(`SELECT * FROM users WHERE id = $1`, [uid]);

  const matches = await query(`
    SELECT m.*, p.predicted_home, p.predicted_away, p.points
    FROM matches m
    LEFT JOIN predictions p ON p.match_id = m.id AND p.user_id = $1
    ORDER BY m.kickoff_time
  `, [uid]);

  res.send(`
    <html><head>${baseStyles}</head>
    <body>
      <h1>${user.name} – Predictions</h1>
      <div class="nav">
        <a href="/leaderboard">Leaderboard</a>
        <a href="/admin/matches">Admin</a>
        <a href="/logout">Logout</a>
      </div>
      <table>
        <tr><th>Match</th><th>Kickoff</th><th>Predict</th><th>Points</th></tr>
        ${matches.map(m => `
          <tr>
            <td>${m.home_team} vs ${m.away_team} (${m.group_name || m.stage})</td>
            <td>${m.kickoff_time}</td>
            <td>
              <form method="POST" action="/me/match/${m.id}">
                <input type="number" name="ph" min="0" value="${m.predicted_home ?? ""}" /> :
                <input type="number" name="pa" min="0" value="${m.predicted_away ?? ""}" />
                <input type="submit" value="Save" />
              </form>
            </td>
            <td>${m.points ?? 0}</td>
          </tr>
        `).join("")}
      </table>
    </body></html>
  `);
});

app.post("/me/match/:mid", requireLogin, async (req, res) => {
  const uid = req.session.userId;
  const { mid } = req.params;
  const ph = Number(req.body.ph);
  const pa = Number(req.body.pa);

  const existing = await queryOne(
    `SELECT * FROM predictions WHERE user_id = $1 AND match_id = $2`,
    [uid, mid]
  );

  if (existing) {
    await query(
      `UPDATE predictions SET predicted_home = $1, predicted_away = $2 WHERE id = $3`,
      [ph, pa, existing.id]
    );
  } else {
    await query(
      `INSERT INTO predictions (user_id, match_id, predicted_home, predicted_away)
       VALUES ($1, $2, $3, $4)`,
      [uid, mid, ph, pa]
    );
  }

  res.redirect("/me/matches");
});

app.get("/admin/matches", requireLogin, async (req, res) => {
  const matches = await query(`SELECT * FROM matches ORDER BY kickoff_time`);

  res.send(`
    <html><head>${baseStyles}</head>
    <body>
      <h1>Admin – Enter Results</h1>
      <a href="/me/matches">Back</a>
      <table>
        <tr><th>Match</th><th>Kickoff</th><th>Final Score</th></tr>
        ${matches.map(m => `
          <tr>
            <td>${m.home_team} vs ${m.away_team} (${m.group_name || m.stage})</td>
            <td>${m.kickoff_time}</td>
            <td>
              <form method="POST" action="/admin/match/${m.id}">
                <input type="number" name="fh" min="0" value="${m.final_home_score ?? ""}" /> :
                <input type="number" name="fa" min="0" value="${m.final_away_score ?? ""}" />
                <input type="submit" value="Save" />
              </form>
            </td>
          </tr>
        `).join("")}
      </table>
    </body></html>
  `);
});

app.post("/admin/match/:mid", requireLogin, async (req, res) => {
  const { mid } = req.params;
  const fh = Number(req.body.fh);
  const fa = Number(req.body.fa);

  await query(
    `UPDATE matches SET final_home_score = $1, final_away_score = $2 WHERE id = $3`,
    [fh, fa, mid]
  );

  res.redirect("/admin/matches");
});

app.get("/leaderboard", requireLogin, async (req, res) => {
  const rows = await query(`
    SELECT u.name, COALESCE(SUM(p.points), 0) AS total
    FROM users u
    LEFT JOIN predictions p ON p.user_id = u.id
    GROUP BY u.id
    ORDER BY total DESC
  `);

  res.send(`
    <html><head>${baseStyles}</head>
    <body>
      <h1>Leaderboard</h1>
      <a href="/me/matches">Back</a>
      <table>
        <tr><th>Rank</th><th>Player</th><th>Points</th></tr>
        ${rows.map((r, i) => `
          <tr>
            <td>${i + 1}</td>
            <td>${r.name}</td>
            <td>${r.total}</td>
          </tr>
        `).join("")}
      </table>
    </body></html>
  `);
});

const port = process.env.PORT || 3000;
app.listen(port, () => console.log(`Running on port ${port}`));
