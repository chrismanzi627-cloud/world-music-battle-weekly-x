
require("dotenv").config();

const express = require("express");
const session = require("express-session");
const MySQLStore = require("express-mysql-session")(session);
const mysql = require("mysql2/promise");
const bcrypt = require("bcryptjs");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const cron = require("node-cron");
const path = require("path");
const fs = require("fs");

const app = express();

const PORT = Number(process.env.PORT || 3000);
const TIME_ZONE = process.env.TIME_ZONE || "Africa/Kigali";
const IS_PRODUCTION = process.env.NODE_ENV === "production";

/* =========================
   DATABASE CONFIGURATION
========================= */

const dbConfig = {
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT || 4000),
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME || "world_music_battle",
  ssl: {
    ca: fs.readFileSync(
      path.join(__dirname, "tidb-ca.pem")
    ),
    rejectUnauthorized: true
  },
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0,
  enableKeepAlive: true
};

if (!dbConfig.host || !dbConfig.user || !dbConfig.password) {
  throw new Error("Missing TiDB credentials in .env");
}

if (!process.env.SESSION_SECRET) {
  throw new Error("SESSION_SECRET is required in .env");
}

const pool = mysql.createPool(dbConfig);

/* =========================
   MIDDLEWARE
========================= */

app.set("trust proxy", 1);

app.use(helmet({
  contentSecurityPolicy: false
}));

app.use(express.json({ limit: "40kb" }));
app.use(express.urlencoded({ extended: false }));

app.use(express.static(path.join(__dirname, "public")));

const sessionStore = new MySQLStore({
  ...dbConfig,
  createDatabaseTable: true,
  clearExpired: true,
  checkExpirationInterval: 15 * 60 * 1000,
  expiration: 24 * 60 * 60 * 1000
});

app.use(session({
  name: "wmb.sid",
  secret: process.env.SESSION_SECRET,
  store: sessionStore,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    secure: IS_PRODUCTION,
    sameSite: "lax",
    maxAge: 24 * 60 * 60 * 1000
  }
}));

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: {
    error: "Too many attempts. Please try again later."
  }
});

/* =========================
   HELPERS
========================= */

function validHttpUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "http:" ||
      url.protocol === "https:";
  } catch {
    return false;
  }
}

function requireAuth(req, res, next) {
  if (!req.session.user) {
    return res.status(401).json({
      error: "Please log in first."
    });
  }
  next();
}

function requireAdmin(req, res, next) {
  if (!req.session.user) {
    return res.status(401).json({
      error: "Please log in first."
    });
  }

  if (req.session.user.role !== "admin") {
    return res.status(403).json({
      error: "Admin access required."
    });
  }

  next();
}

function asyncRoute(handler) {
  return (req, res, next) => {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
}

function validId(value) {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

/* =========================
   DATABASE TABLES
========================= */

async function ensureTables() {
  const statements = [

    `CREATE TABLE IF NOT EXISTS users (
      id INT AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(100) NOT NULL,
      email VARCHAR(190) NOT NULL UNIQUE,
      password_hash VARCHAR(255) NOT NULL,
      role VARCHAR(20) NOT NULL DEFAULT 'user',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB`,

    `CREATE TABLE IF NOT EXISTS artists (
      id INT AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(150) NOT NULL,
      country VARCHAR(100) DEFAULT '',
      photo_url TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB`,

    `CREATE TABLE IF NOT EXISTS songs (
      id INT AUTO_INCREMENT PRIMARY KEY,
      artist_id INT NOT NULL,
      title VARCHAR(200) NOT NULL,
      audio_url TEXT NOT NULL,
      cover_url TEXT,
      is_active TINYINT(1) DEFAULT 1,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_songs_artist (artist_id),
      CONSTRAINT fk_songs_artist
        FOREIGN KEY (artist_id) REFERENCES artists(id)
    ) ENGINE=InnoDB`,

    `CREATE TABLE IF NOT EXISTS weekly_competitions (
      id INT AUTO_INCREMENT PRIMARY KEY,
      title VARCHAR(200) NOT NULL,
      starts_at DATETIME NOT NULL,
      ends_at DATETIME NOT NULL,
      status VARCHAR(20) DEFAULT 'active',
      winner_song_id INT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_competition_status (status)
    ) ENGINE=InnoDB`,

    `CREATE TABLE IF NOT EXISTS weekly_competition_songs (
      id INT AUTO_INCREMENT PRIMARY KEY,
      competition_id INT NOT NULL,
      song_id INT NOT NULL,
      UNIQUE KEY unique_competition_song (competition_id, song_id),
      FOREIGN KEY (competition_id)
        REFERENCES weekly_competitions(id),
      FOREIGN KEY (song_id)
        REFERENCES songs(id)
    ) ENGINE=InnoDB`,

    `CREATE TABLE IF NOT EXISTS weekly_votes (
      id INT AUTO_INCREMENT PRIMARY KEY,
      competition_id INT NOT NULL,
      song_id INT NOT NULL,
      user_id INT NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY unique_user_vote (competition_id, user_id),
      INDEX idx_vote_song (competition_id, song_id),
      FOREIGN KEY (competition_id)
        REFERENCES weekly_competitions(id),
      FOREIGN KEY (song_id)
        REFERENCES songs(id),
      FOREIGN KEY (user_id)
        REFERENCES users(id)
    ) ENGINE=InnoDB`
  ];

  for (const sql of statements) {
    await pool.execute(sql);
  }

  console.log("Database tables checked.");
}

/* =========================
   CREATE ADMIN ACCOUNT
========================= */

async function ensureAdmin() {
  const name = process.env.ADMIN_NAME;
  const email = String(process.env.ADMIN_EMAIL || "").toLowerCase().trim();
  const password = process.env.ADMIN_PASSWORD;

  if (!email || !password) {
    console.log("Admin seed skipped. Configure ADMIN_EMAIL and ADMIN_PASSWORD.");
    return;
  }

  const [rows] = await pool.execute(
    "SELECT id FROM users WHERE email=? LIMIT 1",
    [email]
  );

  if (rows.length) {
    await pool.execute(
      "UPDATE users SET role='admin' WHERE id=?",
      [rows[0].id]
    );
    console.log("Admin account verified.");
    return;
  }

  const hash = await bcrypt.hash(password, 12);

  await pool.execute(
    `INSERT INTO users(name,email,password_hash,role)
     VALUES(?,?,?,'admin')`,
    [name || "World Music Battle Admin", email, hash]
  );

  console.log("Admin account created.");
}

/* =========================
   AUTOMATIC COMPETITION CLOSING
========================= */

async function closeExpiredCompetitions() {
  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();

    const [competitions] = await connection.execute(
      `SELECT id FROM weekly_competitions
       WHERE status='active' AND ends_at<=NOW()
       FOR UPDATE`
    );

    for (const competition of competitions) {
      const [counts] = await connection.execute(
        `SELECT song_id,COUNT(*) AS total
         FROM weekly_votes
         WHERE competition_id=?
         GROUP BY song_id
         ORDER BY total DESC`,
        [competition.id]
      );

      let winnerId = null;

      if (
        counts.length &&
        (counts.length === 1 ||
          Number(counts[0].total) > Number(counts[1].total))
      ) {
        winnerId = counts[0].song_id;
      }

      await connection.execute(
        `UPDATE weekly_competitions
         SET status='closed',winner_song_id=?
         WHERE id=? AND status='active'`,
        [winnerId, competition.id]
      );
    }

    await connection.commit();

    if (competitions.length) {
      console.log("Expired competitions closed:", competitions.length);
    }
  } catch (err) {
    await connection.rollback();
    console.error("Competition closing error:", err);
  } finally {
    connection.release();
  }
}

/* =========================
   HEALTH CHECK
========================= */

app.get("/api/health", asyncRoute(async (req, res) => {
  await pool.query("SELECT 1");

  res.json({
    status: "ok",
    database: "connected",
    project: "World Music Battle Weekly"
  });
}));

/* =========================
   AUTHENTICATION
========================= */

app.post("/api/register", loginLimiter, asyncRoute(async (req, res) => {
  const name = String(req.body.name || "").trim();
  const email = String(req.body.email || "").trim().toLowerCase();
  const password = String(req.body.password || "");

  if (name.length < 2 || name.length > 100 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      password.length < 8 || password.length > 72) {
    return res.status(400).json({
      error: "Enter a valid name, email and password of 8-72 characters."
    });
  }

  const hash = await bcrypt.hash(password, 12);

  try {
    const [result] = await pool.execute(
      `INSERT INTO users(name,email,password_hash,role)
       VALUES(?,?,?,'user')`,
      [name, email, hash]
    );

    req.session.regenerate(err => {
      if (err) return res.status(500).json({ error: "Session error." });

      req.session.user = {
        id: result.insertId,
        name,
        email,
        role: "user"
      };

      req.session.save(saveErr => {
        if (saveErr) return res.status(500).json({ error: "Session error." });

        res.status(201).json({
          message: "Registration successful.",
          user: req.session.user
        });
      });
    });
  } catch (err) {
    if (err.code === "ER_DUP_ENTRY") {
      return res.status(409).json({
        error: "Email already registered."
      });
    }
    throw err;
  }
}));

app.post("/api/login", loginLimiter, asyncRoute(async (req, res) => {
  const email = String(req.body.email || "").trim().toLowerCase();
  const password = String(req.body.password || "");

  const [rows] = await pool.execute(
    `SELECT id,name,email,password_hash,role
     FROM users WHERE email=? LIMIT 1`,
    [email]
  );

  if (!rows.length ||
      !(await bcrypt.compare(password, rows[0].password_hash))) {
    return res.status(401).json({
      error: "Incorrect email or password."
    });
  }

  const user = {
    id: rows[0].id,
    name: rows[0].name,
    email: rows[0].email,
    role: rows[0].role
  };

  req.session.regenerate(err => {
    if (err) return res.status(500).json({ error: "Session error." });

    req.session.user = user;

    req.session.save(saveErr => {
      if (saveErr) return res.status(500).json({ error: "Session error." });

      res.json({
        message: "Login successful.",
        user
      });
    });
  });
}));

app.post("/api/logout", (req, res, next) => {
  req.session.destroy(err => {
    if (err) return next(err);

    res.clearCookie("wmb.sid");
    res.json({ message: "Logged out successfully." });
  });
});

app.get("/api/me", (req, res) => {
  res.json({
    user: req.session.user || null
  });
});

/* =========================
   PUBLIC ARTISTS
========================= */

app.get("/api/artists", asyncRoute(async (req, res) => {
  const [rows] = await pool.execute(
    `SELECT id,name,country,photo_url
     FROM artists ORDER BY name`
  );

  res.json({ artists: rows });
}));

/* =========================
   PUBLIC SONGS
========================= */

app.get("/api/songs", asyncRoute(async (req, res) => {
  const [rows] = await pool.execute(
    `SELECT s.id,s.title,s.audio_url,s.cover_url,
      a.id AS artist_id,a.name AS artist,a.country
     FROM songs s
     JOIN artists a ON a.id=s.artist_id
     WHERE s.is_active=1
     ORDER BY s.title`
  );

  res.json({ songs: rows });
}));

/* =========================
   CURRENT COMPETITION
========================= */

app.get("/api/competition/current", asyncRoute(async (req, res) => {
  const [rows] = await pool.execute(
    `SELECT c.id,c.title,c.starts_at,c.ends_at,c.status,
      (SELECT COUNT(*) FROM weekly_votes v
       WHERE v.competition_id=c.id) AS total_votes
     FROM weekly_competitions c
     WHERE c.status='active'
     ORDER BY c.id DESC LIMIT 1`
  );

  if (!rows.length) {
    return res.json({ competition: null });
  }

  const competition = rows[0];

  const [songs] = await pool.execute(
    `SELECT s.id,s.title,s.cover_url,
      a.name AS artist,
      COUNT(v.id) AS votes
     FROM weekly_competition_songs cs
     JOIN songs s ON s.id=cs.song_id
     JOIN artists a ON a.id=s.artist_id
     LEFT JOIN weekly_votes v
       ON v.competition_id=cs.competition_id
       AND v.song_id=s.id
     WHERE cs.competition_id=?
     GROUP BY s.id,s.title,s.cover_url,a.name
     ORDER BY votes DESC,s.title`,
    [competition.id]
  );

  let hasVoted = false;

  if (req.session.user) {
    const [votes] = await pool.execute(
      `SELECT id FROM weekly_votes
       WHERE competition_id=? AND user_id=? LIMIT 1`,
      [competition.id, req.session.user.id]
    );

    hasVoted = votes.length > 0;
  }

  res.json({
    competition: {
      ...competition,
      songs,
      hasVoted
    }
  });
}));

/* =========================
   VOTING
========================= */

app.post("/api/vote", requireAuth, asyncRoute(async (req, res) => {
  const competitionId = validId(req.body.competitionId);
  const songId = validId(req.body.songId);

  if (!competitionId || !songId) {
    return res.status(400).json({
      error: "Invalid competition or song."
    });
  }

  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();

    const [competitions] = await connection.execute(
      `SELECT id,status,starts_at,ends_at
       FROM weekly_competitions
       WHERE id=? FOR UPDATE`,
      [competitionId]
    );

    if (!competitions.length ||
        competitions[0].status !== "active" ||
        new Date(competitions[0].starts_at) > new Date() ||
        new Date(competitions[0].ends_at) <= new Date()) {
      await connection.rollback();

      return res.status(400).json({
        error: "This competition is not accepting votes."
      });
    }

    const [eligible] = await connection.execute(
      `SELECT id FROM weekly_competition_songs
       WHERE competition_id=? AND song_id=?`,
      [competitionId, songId]
    );

    if (!eligible.length) {
      await connection.rollback();

      return res.status(400).json({
        error: "This song is not in the competition."
      });
    }

    await connection.execute(
      `INSERT INTO weekly_votes(competition_id,song_id,user_id)
       VALUES(?,?,?)`,
      [competitionId, songId, req.session.user.id]
    );

    await connection.commit();

    res.status(201).json({
      message: "Your vote has been recorded."
    });

  } catch (err) {
    await connection.rollback();

    if (err.code === "ER_DUP_ENTRY") {
      return res.status(409).json({
        error: "You have already voted in this competition."
      });
    }

    throw err;
  } finally {
    connection.release();
  }
}));

/* =========================
   WEEKLY WINNERS
========================= */

app.get("/api/winners", asyncRoute(async (req, res) => {
  const [rows] = await pool.execute(
    `SELECT c.id,c.title,c.starts_at,c.ends_at,c.status,
      c.winner_song_id,
      s.title AS winner_title,
      a.name AS winner_artist,
      a.country AS winner_country,
      (SELECT COUNT(*) FROM weekly_votes v
       WHERE v.competition_id=c.id) AS total_votes
     FROM weekly_competitions c
     LEFT JOIN songs s ON s.id=c.winner_song_id
     LEFT JOIN artists a ON a.id=s.artist_id
     WHERE c.status='closed'
     ORDER BY c.id DESC LIMIT 20`
  );

  res.json({ results: rows });
}));

/* =========================
   ADMIN: ARTISTS
========================= */

app.get("/api/admin/artists", requireAdmin, asyncRoute(async (req, res) => {
  const [rows] = await pool.execute(
    "SELECT id,name FROM artists ORDER BY name"
  );

  res.json({ artists: rows });
}));

app.post("/api/admin/artists", requireAdmin, asyncRoute(async (req, res) => {
  const name = String(req.body.name || "").trim();
  const country = String(req.body.country || "").trim();
  const photoUrl = String(req.body.photoUrl || "").trim();

  if (name.length < 2 || name.length > 150 ||
      (photoUrl && !validHttpUrl(photoUrl))) {
    return res.status(400).json({
      error: "Enter a valid artist name and photo URL."
    });
  }

  const [result] = await pool.execute(
    `INSERT INTO artists(name,country,photo_url)
     VALUES(?,?,?)`,
    [name, country, photoUrl || null]
  );

  res.status(201).json({
    id: result.insertId,
    message: "Artist added successfully."
  });
}));

app.put("/api/admin/artists/:id", requireAdmin, asyncRoute(async (req, res) => {
  const id = validId(req.params.id);
  const name = String(req.body.name || "").trim();
  const country = String(req.body.country || "").trim();
  const photoUrl = String(req.body.photoUrl || "").trim();

  if (!id || name.length < 2 || name.length > 150 ||
      (photoUrl && !validHttpUrl(photoUrl))) {
    return res.status(400).json({ error: "Invalid artist information." });
  }

  const [result] = await pool.execute(
    `UPDATE artists SET name=?,country=?,photo_url=? WHERE id=?`,
    [name, country, photoUrl || null, id]
  );

  if (!result.affectedRows) {
    return res.status(404).json({ error: "Artist not found." });
  }

  res.json({ message: "Artist updated." });
}));

/* =========================
   ADMIN: SONGS
========================= */

app.get("/api/admin/songs", requireAdmin, asyncRoute(async (req, res) => {
  const [rows] = await pool.execute(
    `SELECT s.id,s.title,a.name AS artist
     FROM songs s JOIN artists a ON a.id=s.artist_id
     WHERE s.is_active=1 ORDER BY s.title`
  );

  res.json({ songs: rows });
}));

app.post("/api/admin/songs", requireAdmin, asyncRoute(async (req, res) => {
  const artistId = validId(req.body.artistId);
  const title = String(req.body.title || "").trim();
  const audioUrl = String(req.body.audioUrl || "").trim();
  const coverUrl = String(req.body.coverUrl || "").trim();

  if (!artistId || !title || title.length > 200 ||
      !validHttpUrl(audioUrl) ||
      (coverUrl && !validHttpUrl(coverUrl))) {
    return res.status(400).json({
      error: "Select an artist, enter a title and valid audio/cover URLs."
    });
  }

  const [artists] = await pool.execute(
    "SELECT id FROM artists WHERE id=?",
    [artistId]
  );

  if (!artists.length) {
    return res.status(404).json({ error: "Artist not found." });
  }

  const [result] = await pool.execute(
    `INSERT INTO songs(artist_id,title,audio_url,cover_url)
     VALUES(?,?,?,?)`,
    [artistId, title, audioUrl, coverUrl || null]
  );

  res.status(201).json({
    id: result.insertId,
    message: "Song added successfully."
  });
}));

app.put("/api/admin/songs/:id", requireAdmin, asyncRoute(async (req, res) => {
  const id = validId(req.params.id);
  const artistId = validId(req.body.artistId);
  const title = String(req.body.title || "").trim();
  const audioUrl = String(req.body.audioUrl || "").trim();
  const coverUrl = String(req.body.coverUrl || "").trim();

  if (!id || !artistId || !title || title.length > 200 ||
      !validHttpUrl(audioUrl) ||
      (coverUrl && !validHttpUrl(coverUrl))) {
    return res.status(400).json({ error: "Invalid song information." });
  }

  const [result] = await pool.execute(
    `UPDATE songs
     SET artist_id=?,title=?,audio_url=?,cover_url=?
     WHERE id=?`,
    [artistId, title, audioUrl, coverUrl || null, id]
  );

  if (!result.affectedRows) {
    return res.status(404).json({ error: "Song not found." });
  }

  res.json({ message: "Song updated." });
}));

app.delete("/api/admin/songs/:id", requireAdmin, asyncRoute(async (req, res) => {
  const id = validId(req.params.id);

  if (!id) {
    return res.status(400).json({ error: "Invalid song ID." });
  }

  const [result] = await pool.execute(
    "UPDATE songs SET is_active=0 WHERE id=?",
    [id]
  );

  if (!result.affectedRows) {
    return res.status(404).json({ error: "Song not found." });
  }

  res.json({ message: "Song deactivated." });
}));

/* =========================
   ADMIN: CURRENT COMPETITION
========================= */

app.get("/api/admin/competition/current", requireAdmin, asyncRoute(async (req, res) => {
  const [rows] = await pool.execute(
    `SELECT c.id,c.title,c.starts_at,c.ends_at,c.status,
      (SELECT COUNT(*) FROM weekly_votes v
       WHERE v.competition_id=c.id) AS total_votes
     FROM weekly_competitions c
     WHERE c.status='active'
     ORDER BY c.id DESC LIMIT 1`
  );

  if (!rows.length) {
    return res.json({ competition: null });
  }

  const competition = rows[0];

  const [stats] = await pool.execute(
    `SELECT s.id,s.title,a.name AS artist,
      COUNT(v.id) AS votes
     FROM weekly_competition_songs cs
     JOIN songs s ON s.id=cs.song_id
     JOIN artists a ON a.id=s.artist_id
     LEFT JOIN weekly_votes v
       ON v.competition_id=cs.competition_id
       AND v.song_id=s.id
     WHERE cs.competition_id=?
     GROUP BY s.id,s.title,a.name
     ORDER BY votes DESC`,
    [competition.id]
  );

  res.json({
    competition: {
      ...competition,
      songs: stats
    }
  });
}));

/* =========================
   ADMIN: CREATE COMPETITION
========================= */

app.post("/api/admin/competitions", requireAdmin, asyncRoute(async (req, res) => {
  const title = String(req.body.title || "").trim();

  const songIds = [
    ...new Set(
      (Array.isArray(req.body.songIds) ? req.body.songIds : [])
        .map(Number)
    )
  ];

  const startsAt = new Date(req.body.startsAt);
  const endsAt = new Date(req.body.endsAt);

  if (title.length < 3 || title.length > 200 ||
      songIds.length < 2 ||
      songIds.some(id => !Number.isSafeInteger(id) || id <= 0) ||
      Number.isNaN(startsAt.getTime()) ||
      Number.isNaN(endsAt.getTime()) ||
      endsAt <= startsAt) {
    return res.status(400).json({
      error: "Enter a title, at least two songs and valid start/end dates."
    });
  }

  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();

    const [active] = await connection.execute(
      `SELECT id FROM weekly_competitions
       WHERE status='active' LIMIT 1 FOR UPDATE`
    );

    if (active.length) {
      await connection.rollback();

      return res.status(409).json({
        error: "There is already an active competition."
      });
    }

    const placeholders = songIds.map(() => "?").join(",");

    const [validSongs] = await connection.execute(
      `SELECT id FROM songs
       WHERE is_active=1 AND id IN (${placeholders})`,
      songIds
    );

    if (validSongs.length !== songIds.length) {
      await connection.rollback();

      return res.status(400).json({
        error: "One or more selected songs are unavailable."
      });
    }

    const toSqlDate = date =>
      date.toISOString().slice(0, 19).replace("T", " ");

    const [result] = await connection.execute(
      `INSERT INTO weekly_competitions
       (title,starts_at,ends_at,status)
       VALUES(?,?,?,'active')`,
      [title, toSqlDate(startsAt), toSqlDate(endsAt)]
    );

    for (const songId of songIds) {
      await connection.execute(
        `INSERT INTO weekly_competition_songs
         (competition_id,song_id) VALUES(?,?)`,
        [result.insertId, songId]
      );
    }

    await connection.commit();

    res.status(201).json({
      id: result.insertId,
      message: "Weekly competition created."
    });

  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}));

/* =========================
   ADMIN: CLOSE COMPETITION
========================= */

app.post("/api/admin/competitions/:id/close", requireAdmin, asyncRoute(async (req, res) => {
  const id = validId(req.params.id);

  if (!id) {
    return res.status(400).json({ error: "Invalid competition ID." });
  }

  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();

    const [competitions] = await connection.execute(
      `SELECT id,status FROM weekly_competitions
       WHERE id=? FOR UPDATE`,
      [id]
    );

    if (!competitions.length || competitions[0].status !== "active") {
      await connection.rollback();

      return res.status(404).json({
        error: "Active competition not found."
      });
    }

    const [counts] = await connection.execute(
      `SELECT song_id,COUNT(*) AS total
       FROM weekly_votes
       WHERE competition_id=?
       GROUP BY song_id
       ORDER BY total DESC`,
      [id]
    );

    let winnerId = null;

    if (counts.length &&
        (counts.length === 1 ||
         Number(counts[0].total) > Number(counts[1].total))) {
      winnerId = counts[0].song_id;
    }

    await connection.execute(
      `UPDATE weekly_competitions
       SET status='closed',winner_song_id=?,
       ends_at=LEAST(ends_at,NOW())
       WHERE id=?`,
      [winnerId, id]
    );

    await connection.commit();

    res.json({
      ok: true,
      winnerSongId: winnerId,
      message: winnerId
        ? "Competition closed and winner published."
        : "Competition closed. There was a tie or no votes."
    });

  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}));

/* =========================
   ADMIN: ALL COMPETITIONS
========================= */

app.get("/api/admin/competitions", requireAdmin, asyncRoute(async (req, res) => {
  const [rows] = await pool.execute(
    `SELECT c.id,c.title,c.starts_at,c.ends_at,c.status,
      c.winner_song_id,
      COUNT(v.id) AS total_votes
     FROM weekly_competitions c
     LEFT JOIN weekly_votes v ON v.competition_id=c.id
     GROUP BY c.id,c.title,c.starts_at,c.ends_at,
       c.status,c.winner_song_id
     ORDER BY c.id DESC LIMIT 100`
  );

  res.json({ competitions: rows });
}));

/* =========================
   FRONTEND FALLBACK
========================= */

app.get("*", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

/* =========================
   ERROR HANDLER
========================= */

app.use((err, req, res, next) => {
  console.error("Server error:", err);

  if (res.headersSent) return next(err);

  res.status(500).json({
    error: "An unexpected server error occurred."
  });
});

/* =========================
   START SERVER
========================= */

async function startServer() {
  try {
    await pool.query("SELECT 1");

    console.log("TiDB Cloud database connected.");

    await ensureTables();
    await ensureAdmin();
    await closeExpiredCompetitions();

    cron.schedule("* * * * *", () => {
      closeExpiredCompetitions().catch(err => {
        console.error("Cron error:", err);
      });
    }, {
      timezone: TIME_ZONE
    });

    app.listen(PORT, () => {
      console.log(
        `WORLD MUSIC BATTLE running at http://localhost:${PORT} (${TIME_ZONE})`
      );
    });

  } catch (err) {
    console.error("Database connection failed:", err.message);
    process.exit(1);
  }
}

startServer();

process.on("SIGTERM", async () => {
  await pool.end();
  sessionStore.close();
  process.exit(0);
});
