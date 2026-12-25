
'use strict';

require('dotenv').config();

const express = require('express');
const session = require('express-session');
const MySQLStore = require('express-mysql-session')(session);
const mysql = require('mysql2/promise');
const bcrypt = require('bcryptjs');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const cron = require('node-cron');
const path = require('path');

const app = express();

const PORT = Number(process.env.PORT || 3000);
const TIME_ZONE = process.env.TIME_ZONE || 'Africa/Kigali';
const isProduction = process.env.NODE_ENV === 'production';

// ==========================================
// DATABASE CONFIGURATION - TIDB CLOUD SSL
// ==========================================

const dbConfig = {
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT || 4000),
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,

  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0,

  // TiDB Cloud requires encrypted connections
  ssl: {
    minVersion: 'TLSv1.2'
  },

  connectTimeout: 20000,
  timezone: 'Z'
};

if (
  !dbConfig.host ||
  !dbConfig.user ||
  !dbConfig.password ||
  !dbConfig.database
) {
  console.error(
    'Missing DB_HOST, DB_USER, DB_PASSWORD or DB_NAME.'
  );
  process.exit(1);
}

if (isProduction && !process.env.SESSION_SECRET) {
  console.error('SESSION_SECRET must be configured.');
  process.exit(1);
}

const pool = mysql.createPool(dbConfig);

// ==========================================
// SESSION STORE - ALSO USES SSL
// ==========================================

const sessionStore = new MySQLStore({
  createDatabaseTable: true,
  clearExpired: true,
  checkExpirationInterval: 15 * 60 * 1000,
  expiration: 24 * 60 * 60 * 1000
}, pool);

sessionStore.on('error', (err) => {
  console.error(
    'Session store database error:',
    err.code || err.message
  );
});

// ==========================================
// EXPRESS MIDDLEWARE
// ==========================================

app.set('trust proxy', 1);

app.use(helmet({
  contentSecurityPolicy: false
}));

app.use(express.json({
  limit: '40kb'
}));

app.use(express.urlencoded({
  extended: false,
  limit: '40kb'
}));

app.use(session({
  name: 'wmb.sid',

  secret:
    process.env.SESSION_SECRET ||
    'local-development-only-change-this-secret',

  store: sessionStore,

  resave: false,
  saveUninitialized: false,
  rolling: true,

  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    secure: isProduction,
    maxAge: 24 * 60 * 60 * 1000
  }
}));

// ==========================================
// STATIC WEBSITE
// ==========================================

const publicDir = path.join(__dirname, 'public');

app.use(express.static(publicDir));

app.get('/admin', (req, res) => {
  res.sendFile(path.join(publicDir, 'admin.html'));
});

app.get('/admin.html', (req, res) => {
  res.sendFile(path.join(publicDir, 'admin.html'));
});

// ==========================================
// RATE LIMITING
// ==========================================

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false
});

const voteLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false
});

// ==========================================
// AUTHENTICATION HELPERS
// ==========================================

function requireUser(req, res, next) {
  if (!req.session.user) {
    return res.status(401).json({
      error: 'Please log in before voting.'
    });
  }

  next();
}

function requireAdmin(req, res, next) {
  if (
    !req.session.user ||
    req.session.user.role !== 'admin'
  ) {
    return res.status(403).json({
      error: 'Admin access required.'
    });
  }

  next();
}

function validHttpUrl(value) {
  try {
    return ['http:', 'https:'].includes(
      new URL(value).protocol
    );
  } catch {
    return false;
  }
}

function asyncRoute(handler) {
  return (req, res, next) => {
    Promise.resolve(
      handler(req, res, next)
    ).catch(next);
  };
}

// ==========================================
// CREATE ADMIN ACCOUNT
// ==========================================

async function ensureAdmin() {
  const email = String(
    process.env.ADMIN_EMAIL || ''
  ).trim().toLowerCase();

  const password = process.env.ADMIN_PASSWORD;

  if (!email || !password) {
    console.warn(
      'ADMIN_EMAIL or ADMIN_PASSWORD is not configured.'
    );
    return;
  }

  const [rows] = await pool.execute(
    'SELECT id FROM users WHERE email = ? LIMIT 1',
    [email]
  );

  if (rows.length) {
    console.log('Admin account verified.');
    return;
  }

  const hash = await bcrypt.hash(password, 12);

  await pool.execute(
    `INSERT INTO users
     (name, email, password_hash, role)
     VALUES (?, ?, ?, 'admin')`,
    [
      process.env.ADMIN_NAME || 'Admin',
      email,
      hash
    ]
  );

  console.log('Admin account created.');
}

// ==========================================
// AUTOMATIC WEEKLY COMPETITION CLOSING
// ==========================================

async function closeExpiredCompetitions() {
  const [expired] = await pool.execute(
    `SELECT id
     FROM weekly_competitions
     WHERE status = 'active'
     AND ends_at <= NOW()`
  );

  for (const item of expired) {
    const connection = await pool.getConnection();

    try {
      await connection.beginTransaction();

      const [locked] = await connection.execute(
        `SELECT id, status
         FROM weekly_competitions
         WHERE id = ?
         FOR UPDATE`,
        [item.id]
      );

      if (
        !locked.length ||
        locked[0].status !== 'active'
      ) {
        await connection.rollback();
        continue;
      }

      const [counts] = await connection.execute(
        `SELECT song_id, COUNT(*) AS total
         FROM weekly_votes
         WHERE competition_id = ?
         GROUP BY song_id
         ORDER BY total DESC`,
        [item.id]
      );

      let winnerId = null;

      if (
        counts.length &&
        (
          counts.length === 1 ||
          Number(counts[0].total) >
          Number(counts[1].total)
        )
      ) {
        winnerId = counts[0].song_id;
      }

      await connection.execute(
        `UPDATE weekly_competitions
         SET status = 'closed',
         winner_song_id = ?
         WHERE id = ?`,
        [winnerId, item.id]
      );

      await connection.commit();

      console.log(
        `Competition #${item.id} closed.`
      );

    } catch (err) {
      try {
        await connection.rollback();
      } catch (_) {}

      console.error(
        'Could not close expired competition:',
        err.code || err.message
      );

    } finally {
      connection.release();
    }
  }
}

// ==========================================
// HEALTH CHECK
// ==========================================

app.get('/health', (req, res) => {
  res.json({
    ok: true,
    service: 'world-music-battle-weekly'
  });
});

// ==========================================
// CURRENT USER
// ==========================================

app.get('/api/me', (req, res) => {
  res.json({
    user: req.session.user || null
  });
});

// ==========================================
// REGISTER
// ==========================================

app.post(
  '/api/register',
  authLimiter,
  asyncRoute(async (req, res) => {

    const name = String(
      req.body.name || ''
    ).trim();

    const email = String(
      req.body.email || ''
    ).trim().toLowerCase();

    const password = String(
      req.body.password || ''
    );

    if (
      name.length < 2 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      password.length < 8
    ) {
      return res.status(400).json({
        error:
          'Enter your name, a valid email and a password of at least 8 characters.'
      });
    }

    const hash = await bcrypt.hash(password, 12);

    const [result] = await pool.execute(
      `INSERT INTO users
       (name, email, password_hash)
       VALUES (?, ?, ?)`,
      [name, email, hash]
    );

    req.session.user = {
      id: result.insertId,
      name,
      email,
      role: 'user'
    };

    req.session.save((err) => {
      if (err) {
        return res.status(500).json({
          error: 'Could not save login session.'
        });
      }

      res.status(201).json({
        user: req.session.user
      });
    });
  })
);

// ==========================================
// LOGIN
// ==========================================

app.post(
  '/api/login',
  authLimiter,
  asyncRoute(async (req, res) => {

    const email = String(
      req.body.email || ''
    ).trim().toLowerCase();

    const password = String(
      req.body.password || ''
    );

    const [rows] = await pool.execute(
      `SELECT id, name, email,
       password_hash, role
       FROM users
       WHERE email = ?
       LIMIT 1`,
      [email]
    );

    if (
      !rows.length ||
      !(await bcrypt.compare(
        password,
        rows[0].password_hash
      ))
    ) {
      return res.status(401).json({
        error: 'Incorrect email or password.'
      });
    }

    const user = rows[0];

    req.session.regenerate((err) => {
      if (err) {
        return res.status(500).json({
          error: 'Could not start login session.'
        });
      }

      req.session.user = {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role
      };

      req.session.save((saveErr) => {
        if (saveErr) {
          return res.status(500).json({
            error: 'Could not save login session.'
          });
        }

        res.json({
          user: req.session.user
        });
      });
    });
  })
);

// ==========================================
// LOGOUT
// ==========================================

app.post('/api/logout', (req, res) => {

  req.session.destroy((err) => {

    res.clearCookie('wmb.sid');

    if (err) {
      return res.status(500).json({
        error: 'Logout failed.'
      });
    }

    res.json({
      ok: true
    });
  });
});

// ==========================================
// CURRENT WEEKLY COMPETITION
// ==========================================

app.get(
  '/api/competition/current',
  asyncRoute(async (req, res) => {

    const userId = req.session.user
      ? req.session.user.id
      : 0;

    const [competitions] = await pool.execute(
      `SELECT c.id, c.title,
       c.starts_at, c.ends_at, c.status,

       EXISTS(
         SELECT 1
         FROM weekly_votes v
         WHERE v.competition_id = c.id
         AND v.user_id = ?
       ) AS has_voted,

       (
         SELECT song_id
         FROM weekly_votes v
         WHERE v.competition_id = c.id
         AND v.user_id = ?
         LIMIT 1
       ) AS my_vote

       FROM weekly_competitions c

       WHERE c.status = 'active'
       AND c.starts_at <= NOW()
       AND c.ends_at > NOW()

       ORDER BY c.id DESC
       LIMIT 1`,
      [userId, userId]
    );

    if (!competitions.length) {
      return res.json({
        competition: null
      });
    }

    const c = competitions[0];

    const [songs] = await pool.execute(
      `SELECT
       s.id,
       s.artist_id,
       s.title,
       s.audio_url,
       s.cover_url,
       a.name AS artist,
       a.country,
       a.photo_url

       FROM weekly_competition_songs cs

       JOIN songs s
       ON s.id = cs.song_id

       JOIN artists a
       ON a.id = s.artist_id

       WHERE cs.competition_id = ?

       ORDER BY s.title`,
      [c.id]
    );

    res.json({
      competition: {
        id: c.id,
        title: c.title,
        startsAt: c.starts_at,
        endsAt: c.ends_at,
        hasVoted: Boolean(c.has_voted),
        myVote: c.my_vote,

        songs: songs.map(s => ({
          id: s.id,
          artistId: s.artist_id,
          title: s.title,
          audioUrl: s.audio_url,
          coverUrl: s.cover_url,
          artist: s.artist,
          country: s.country,
          photoUrl: s.photo_url
        }))
      }
    });
  })
);

// ==========================================
// VOTING SYSTEM - ONE VOTE PER USER
// ==========================================

app.post(
  '/api/competition/:id/vote',
  requireUser,
  voteLimiter,
  asyncRoute(async (req, res) => {

    const competitionId = Number(
      req.params.id
    );

    const songId = Number(
      req.body.songId
    );

    if (
      !Number.isInteger(competitionId) ||
      !Number.isInteger(songId)
    ) {
      return res.status(400).json({
        error: 'Invalid vote.'
      });
    }

    const [active] = await pool.execute(
      `SELECT c.id
       FROM weekly_competitions c

       JOIN weekly_competition_songs cs
       ON cs.competition_id = c.id
       AND cs.song_id = ?

       WHERE c.id = ?
       AND c.status = 'active'
       AND c.starts_at <= NOW()
       AND c.ends_at > NOW()`,
      [songId, competitionId]
    );

    if (!active.length) {
      return res.status(400).json({
        error:
          'This competition is closed or this song is not competing.'
      });
    }

    try {

      await pool.execute(
        `INSERT INTO weekly_votes
         (competition_id, user_id, song_id)
         VALUES (?, ?, ?)`,
        [
          competitionId,
          req.session.user.id,
          songId
        ]
      );

      res.json({
        ok: true,
        message: 'Your one vote has been counted.'
      });

    } catch (err) {

      if (err.code === 'ER_DUP_ENTRY') {
        return res.status(409).json({
          error:
            'You have already voted in this competition.'
        });
      }

      throw err;
    }
  })
);

// ==========================================
// WEEKLY WINNERS
// ==========================================

const winnersHandler = asyncRoute(
  async (req, res) => {

    const [rows] = await pool.execute(
      `SELECT
       c.id,
       c.title,
       c.starts_at,
       c.ends_at,
       c.status,
       c.winner_song_id,

       s.title AS winner_title,
       a.name AS winner_artist,
       a.country AS winner_country,

       (
         SELECT COUNT(*)
         FROM weekly_votes v
         WHERE v.competition_id = c.id
       ) AS total_votes

       FROM weekly_competitions c

       LEFT JOIN songs s
       ON s.id = c.winner_song_id

       LEFT JOIN artists a
       ON a.id = s.artist_id

       WHERE c.status = 'closed'

       ORDER BY c.id DESC

       LIMIT 20`
    );

    res.json({
      results: rows,
      winners: rows
    });
  }
);

app.get('/api/results', winnersHandler);
app.get('/api/winners', winnersHandler);

// ==========================================
// PUBLIC ARTISTS
// ==========================================

app.get(
  '/api/artists',
  asyncRoute(async (req, res) => {

    const [rows] = await pool.execute(
      `SELECT id, name, country, photo_url
       FROM artists
       ORDER BY name`
    );

    res.json({
      artists: rows
    });
  })
);

// ==========================================
// PUBLIC SONGS
// ==========================================

app.get(
  '/api/songs',
  asyncRoute(async (req, res) => {

    const [rows] = await pool.execute(
      `SELECT
       s.id,
       s.title,
       s.audio_url,
       s.cover_url,
       a.name AS artist

       FROM songs s

       JOIN artists a
       ON a.id = s.artist_id

       WHERE s.is_active = 1

       ORDER BY s.title`
    );

    res.json({
      songs: rows
    });
  })
);

// ==========================================
// ==========================================
// ADMIN DASHBOARD STATISTICS
// ==========================================
app.get(
  '/api/admin/stats',
  requireAdmin,
  asyncRoute(async (req, res) => {
    const queries = await Promise.all([
      pool.execute('SELECT COUNT(*) AS total FROM users'),
      pool.execute('SELECT COUNT(*) AS total FROM artists'),
      pool.execute('SELECT COUNT(*) AS total FROM songs'),
      pool.execute('SELECT COUNT(*) AS total FROM weekly_competitions'),
      pool.execute('SELECT COUNT(*) AS total FROM weekly_votes'),
      pool.execute(
        "SELECT COUNT(*) AS total FROM weekly_competitions WHERE status = 'active'"
      )
    ]);
    res.json({
      users: Number(queries[0][0][0].total),
      artists: Number(queries[1][0][0].total),
      songs: Number(queries[2][0][0].total),
      competitions: Number(queries[3][0][0].total),
      votes: Number(queries[4][0][0].total),
      activeCompetitions: Number(queries[5][0][0].total)
    });
  })
);
// ADMIN - USERS
app.get(
  '/api/admin/users',
  requireAdmin,
  asyncRoute(async (req, res) => {
    const [rows] = await pool.execute(
      `SELECT id, name, email, role, created_at
       FROM users
       ORDER BY created_at DESC
       LIMIT 200`
    );
    res.json({ users: rows });
  })
);
// ADMIN - VOTING HISTORY
app.get(
  '/api/admin/voting-history',
  requireAdmin,
  asyncRoute(async (req, res) => {
    const [rows] = await pool.execute(
      `SELECT
        v.id,
        u.name AS user_name,
        u.email AS user_email,
        s.title AS song_title,
        a.name AS artist_name,
        c.title AS competition_title,
        v.created_at
       FROM weekly_votes v
       JOIN users u ON u.id = v.user_id
       JOIN songs s ON s.id = v.song_id
       JOIN artists a ON a.id = s.artist_id
       JOIN weekly_competitions c ON c.id = v.competition_id
       ORDER BY v.created_at DESC, v.id DESC
       LIMIT 100`
    );
    res.json({ history: rows });
  })
);// ADMIN - ARTISTS
// ==========================================

app.get(
  '/api/admin/artists',
  requireAdmin,
  asyncRoute(async (req, res) => {
    const [rows] = await pool.execute(
      `SELECT
        id,
        name,
        country,
        photo_url
       FROM artists
       ORDER BY name`
    );
    res.json({
      artists: rows
    });
  })
);// ==========================================
// ADMIN - SONGS
// ==========================================

app.get(
  '/api/admin/songs',
  requireAdmin,
  asyncRoute(async (req, res) => {
    const [rows] = await pool.execute(
      `SELECT
       s.id,
       s.artist_id AS artistId,
       s.title,
       s.audio_url AS audioUrl,
       s.cover_url AS coverUrl,
       s.is_active,
       a.name AS artist
       FROM songs s
       JOIN artists a ON a.id = s.artist_id
       ORDER BY s.title`
    );
    res.json({ songs: rows });
  })
);

// ==========================================
// ADMIN - CURRENT COMPETITION
// ==========================================

app.get(
  '/api/admin/competition/current',
  requireAdmin,
  asyncRoute(async (req, res) => {

    const [rows] = await pool.execute(
      `SELECT
       c.id,
       c.title,
       c.starts_at,
       c.ends_at,
       c.status,

       (
         SELECT COUNT(*)
         FROM weekly_votes v
         WHERE v.competition_id = c.id
       ) AS total_votes

       FROM weekly_competitions c

       WHERE c.status = 'active'

       ORDER BY c.id DESC

       LIMIT 1`
    );

    if (!rows.length) {
      return res.json({
        competition: null
      });
    }

    const c = rows[0];

    const [stats] = await pool.execute(
      `SELECT
       s.id,
       s.title,
       a.name AS artist,
       COUNT(v.id) AS votes

       FROM weekly_competition_songs cs

       JOIN songs s
       ON s.id = cs.song_id

       JOIN artists a
       ON a.id = s.artist_id

       LEFT JOIN weekly_votes v
       ON v.competition_id = cs.competition_id
       AND v.song_id = s.id

       WHERE cs.competition_id = ?

       GROUP BY s.id, s.title, a.name

       ORDER BY votes DESC`,
      [c.id]
    );

    res.json({
      competition: {
        ...c,
        songs: stats
      }
    });
  })
);

// ==========================================
// ==========================================
// ADMIN - EDIT ARTIST
// ==========================================
app.put(
  '/api/admin/artists/:id',
  requireAdmin,
  asyncRoute(async (req, res) => {
    const id = Number(req.params.id);
    const name = String(req.body.name || '').trim();
    const country = String(req.body.country || '').trim();
    const photoUrl = String(req.body.photoUrl || '').trim();
    if (
      !Number.isInteger(id) ||
      id < 1 ||
      name.length < 2 ||
      (photoUrl && !validHttpUrl(photoUrl))
    ) {
      return res.status(400).json({
        error: 'Invalid artist information.'
      });
    }
    const [result] = await pool.execute(
      `UPDATE artists
       SET name = ?,
           country = ?,
           photo_url = ?
       WHERE id = ?`,
      [name, country, photoUrl, id]
    );
    if (result.affectedRows === 0) {
      const [rows] = await pool.execute(
        'SELECT id FROM artists WHERE id = ?',
        [id]
      );
      if (!rows.length) {
        return res.status(404).json({
          error: 'Artist not found.'
        });
      }
    }
    res.json({
      ok: true,
      message: 'Artist updated successfully.'
    });
  })
);
// ==========================================
// ADMIN - ACTIVATE / DEACTIVATE SONG
// ==========================================
app.patch(
  '/api/admin/songs/:id/status',
  requireAdmin,
  asyncRoute(async (req, res) => {
    const id = Number(req.params.id);
    const active = req.body.active;
    if (
      !Number.isInteger(id) ||
      id < 1 ||
      typeof active !== 'boolean'
    ) {
      return res.status(400).json({
        error: 'Invalid song status.'
      });
    }
    const [result] = await pool.execute(
      `UPDATE songs
       SET is_active = ?
       WHERE id = ?`,
      [active ? 1 : 0, id]
    );
    if (result.affectedRows === 0) {
      const [rows] = await pool.execute(
        'SELECT id FROM songs WHERE id = ?',
        [id]
      );
      if (!rows.length) {
        return res.status(404).json({
          error: 'Song not found.'
        });
      }
    }
    res.json({
      ok: true,
      active,
      message: active
        ? 'Song activated successfully.'
        : 'Song deactivated successfully.'
    });
  })
);
// ADMIN - DELETE ARTIST
app.delete(
  '/api/admin/artists/:id',
  requireAdmin,
  asyncRoute(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) {
      return res.status(400).json({ error: 'Invalid artist ID.' });
    }
    const [artists] = await pool.execute(
      'SELECT id FROM artists WHERE id = ?',
      [id]
    );
    if (!artists.length) {
      return res.status(404).json({ error: 'Artist not found.' });
    }
    const [songs] = await pool.execute(
      'SELECT COUNT(*) AS total FROM songs WHERE artist_id = ?',
      [id]
    );
    if (Number(songs[0].total) > 0) {
      return res.status(409).json({
        error: 'This artist cannot be deleted because songs are linked to this artist. Remove or reassign the songs first.'
      });
    }
    await pool.execute('DELETE FROM artists WHERE id = ?', [id]);
    res.json({ ok: true, message: 'Artist deleted successfully.' });
  })
);
// ADMIN - ADD ARTIST
// ==========================================

app.post(
  '/api/admin/artists',
  requireAdmin,
  asyncRoute(async (req, res) => {

    const name = String(
      req.body.name || ''
    ).trim();

    const country = String(
      req.body.country || ''
    ).trim();

    const photoUrl = String(
      req.body.photoUrl || ''
    ).trim();

    if (
      name.length < 2 ||
      (photoUrl && !validHttpUrl(photoUrl))
    ) {
      return res.status(400).json({
        error:
          'Enter an artist name and a valid photo URL.'
      });
    }

    const [result] = await pool.execute(
      `INSERT INTO artists
       (name, country, photo_url)
       VALUES (?, ?, ?)`,
      [name, country, photoUrl]
    );

    res.status(201).json({
      id: result.insertId
    });
  })
);

// ==========================================
// ADMIN - DELETE SONG
app.delete(
  '/api/admin/songs/:id',
  requireAdmin,
  asyncRoute(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) {
      return res.status(400).json({ error: 'Invalid song ID.' });
    }
    const [songs] = await pool.execute(
      'SELECT id FROM songs WHERE id = ?',
      [id]
    );
    if (!songs.length) {
      return res.status(404).json({ error: 'Song not found.' });
    }
    const [competitionSongs] = await pool.execute(
      'SELECT COUNT(*) AS total FROM weekly_competition_songs WHERE song_id = ?',
      [id]
    );
    const [votes] = await pool.execute(
      'SELECT COUNT(*) AS total FROM weekly_votes WHERE song_id = ?',
      [id]
    );
    const [winners] = await pool.execute(
      'SELECT COUNT(*) AS total FROM weekly_competitions WHERE winner_song_id = ?',
      [id]
    );
    if (
      Number(competitionSongs[0].total) > 0 ||
      Number(votes[0].total) > 0 ||
      Number(winners[0].total) > 0
    ) {
      return res.status(409).json({
        error: 'This song cannot be deleted because it has competition or voting history. You can deactivate it instead.'
      });
    }
    await pool.execute('DELETE FROM songs WHERE id = ?', [id]);
    res.json({ ok: true, message: 'Song deleted successfully.' });
  })
);
// ADMIN - ADD SONG
// ==========================================

app.post(
  '/api/admin/songs',
  requireAdmin,
  asyncRoute(async (req, res) => {

    const artistId = Number(
      req.body.artistId
    );

    const title = String(
      req.body.title || ''
    ).trim();

    const audioUrl = String(
      req.body.audioUrl || ''
    ).trim();

    const coverUrl = String(
      req.body.coverUrl || ''
    ).trim();

    if (
      !Number.isInteger(artistId) ||
      !title ||
      !validHttpUrl(audioUrl) ||
      (coverUrl && !validHttpUrl(coverUrl))
    ) {
      return res.status(400).json({
        error:
          'Select an artist, enter a title and valid audio URL.'
      });
    }

    const [result] = await pool.execute(
      `INSERT INTO songs
       (artist_id, title, audio_url, cover_url)
       VALUES (?, ?, ?, ?)`,
      [artistId, title, audioUrl, coverUrl]
    );

    res.status(201).json({
      id: result.insertId
    });
  })
);

// ==========================================
// ADMIN - CREATE WEEKLY COMPETITION
// ==========================================

app.post(
  '/api/admin/competitions',
  requireAdmin,
  asyncRoute(async (req, res) => {

    const title = String(
      req.body.title || ''
    ).trim();

    const songIds = [
      ...new Set(
        (
          Array.isArray(req.body.songIds)
            ? req.body.songIds
            : []
        ).map(Number)
      )
    ];

    const start = new Date(req.body.startsAt);
    const end = new Date(req.body.endsAt);

    if (
      title.length < 3 ||
      songIds.length < 2 ||
      songIds.some(id => !Number.isInteger(id)) ||
      Number.isNaN(start.getTime()) ||
      Number.isNaN(end.getTime()) ||
      end <= start
    ) {
      return res.status(400).json({
        error:
          'Enter a title, select at least two songs, and choose valid start/end dates.'
      });
    }

    const connection = await pool.getConnection();

    try {

      await connection.beginTransaction();

      const [active] = await connection.execute(
        `SELECT id
         FROM weekly_competitions
         WHERE status = 'active'
         LIMIT 1
         FOR UPDATE`
      );

      if (active.length) {
        await connection.rollback();

        return res.status(409).json({
          error:
            'There is already an active competition.'
        });
      }

      const placeholders = songIds
        .map(() => '?')
        .join(',');

      const [validSongs] = await connection.execute(
        `SELECT id
         FROM songs
         WHERE is_active = 1
         AND id IN (${placeholders})`,
        songIds
      );

      if (validSongs.length !== songIds.length) {
        await connection.rollback();

        return res.status(400).json({
          error:
            'One or more selected songs are unavailable.'
        });
      }

      const [result] = await connection.execute(
        `INSERT INTO weekly_competitions
         (title, starts_at, ends_at, status)
         VALUES (?, ?, ?, 'active')`,
        [
          title,
          start.toISOString().slice(0, 19).replace('T', ' '),
          end.toISOString().slice(0, 19).replace('T', ' ')
        ]
      );

      for (const songId of songIds) {
        await connection.execute(
          `INSERT INTO weekly_competition_songs
           (competition_id, song_id)
           VALUES (?, ?)`,
          [result.insertId, songId]
        );
      }

      await connection.commit();

      res.status(201).json({
        id: result.insertId,
        message: 'Weekly competition created.'
      });

    } catch (err) {

      try {
        await connection.rollback();
      } catch (_) {}

      throw err;

    } finally {
      connection.release();
    }
  })
);

// ==========================================
// ADMIN - CLOSE COMPETITION
// ==========================================

app.post(
  '/api/admin/competitions/:id/close',
  requireAdmin,
  asyncRoute(async (req, res) => {

    const id = Number(req.params.id);

    if (!Number.isInteger(id)) {
      return res.status(400).json({
        error: 'Invalid competition.'
      });
    }

    const connection = await pool.getConnection();

    try {

      await connection.beginTransaction();

      const [competitions] = await connection.execute(
        `SELECT id, status
         FROM weekly_competitions
         WHERE id = ?
         FOR UPDATE`,
        [id]
      );

      if (
        !competitions.length ||
        competitions[0].status !== 'active'
      ) {
        await connection.rollback();

        return res.status(404).json({
          error: 'Active competition not found.'
        });
      }

      const [counts] = await connection.execute(
        `SELECT song_id, COUNT(*) AS total
         FROM weekly_votes
         WHERE competition_id = ?
         GROUP BY song_id
         ORDER BY total DESC`,
        [id]
      );

      let winnerId = null;

      if (
        counts.length &&
        (
          counts.length === 1 ||
          Number(counts[0].total) >
          Number(counts[1].total)
        )
      ) {
        winnerId = counts[0].song_id;
      }

      await connection.execute(
        `UPDATE weekly_competitions
         SET status = 'closed',
         winner_song_id = ?,
         ends_at = LEAST(ends_at, NOW())
         WHERE id = ?`,
        [winnerId, id]
      );

      await connection.commit();

      res.json({
        ok: true,
        winnerSongId: winnerId,
        message: winnerId
          ? 'Competition closed and winner published.'
          : 'Competition closed with a tie or no votes.'
      });

    } catch (err) {

      try {
        await connection.rollback();
      } catch (_) {}

      throw err;

    } finally {
      connection.release();
    }
  })
);

// ==========================================
// GLOBAL ERROR HANDLER
// ==========================================

app.use((err, req, res, next) => {
  console.error('========== SERVER ERROR ==========');
  console.error('Time:', new Date().toISOString());
  console.error('Method:', req.method);
  console.error('URL:', req.originalUrl);
  console.error('Error code:', err.code || 'N/A');
  console.error('Error message:', err.message);
  console.error('Stack:', err.stack);
  console.error('==================================');

  if (res.headersSent) {
    return next(err);
  }

  res.status(500).json({
    error: 'An unexpected server error occurred.',
    request: req.originalUrl
  });
});

// ==========================================
// FRONTEND ROUTE
// ==========================================

app.get('*', (req, res) => {
  res.sendFile(
    path.join(publicDir, 'index.html')
  );
});

// ==========================================
// START SERVER
// ==========================================

async function start() {

  try {

    await pool.query('SELECT 1');

    console.log(
      'TiDB Cloud database connected using TLS.'
    );

    await ensureAdmin();

    await closeExpiredCompetitions();

    cron.schedule(
      '* * * * *',
      () => {
        closeExpiredCompetitions().catch(err => {
          console.error(
            'Competition scheduler error:',
            err.code || err.message
          );
        });
      },
      {
        timezone: TIME_ZONE
      }
    );

    app.listen(PORT, '0.0.0.0', () => {

      console.log(
        `WORLD MUSIC BATTLE running on port ${PORT} (${TIME_ZONE}).`
      );

    });

  } catch (err) {

    console.error(
      'Startup failed:',
      err.code || err.message
    );

    process.exit(1);
  }
}

start();




