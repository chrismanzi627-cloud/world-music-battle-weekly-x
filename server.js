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

const app = express();
const PORT = Number(process.env.PORT || 3000);
const TIME_ZONE = process.env.TIME_ZONE || "Africa/Kigali";
const dbConfig = {
  host: process.env.DB_HOST || "localhost",
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || "root",
  password: process.env.DB_PASSWORD || "",
  database: process.env.DB_NAME || "world_music_battle",
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0
};
const pool = mysql.createPool(dbConfig);

app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: "40kb" }));
app.use(express.urlencoded({ extended: false }));
const sessionStore = new MySQLStore({ ...dbConfig, createDatabaseTable: true });
app.use(session({
  name: "wmb.sid",
  secret: process.env.SESSION_SECRET || "development_only_change_this_secret",
  store: sessionStore,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: 24 * 60 * 60 * 1000
  }
}));
app.use(express.static(path.join(__dirname, "public")));
// ADMIN DASHBOARD PAGE
app.get("/admin", (req, res) => {
    res.sendFile(path.join(__dirname, "public", "admin.html"));
});

app.get("/admin.html", (req, res) => {
    res.sendFile(path.join(__dirname, "public", "admin.html"));
});

const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false });
const voteLimiter = rateLimit({ windowMs: 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false });

function requireUser(req,res,next) {
  if (!req.session.user) return res.status(401).json({error:"Please log in before voting."});
  next();
}
function requireAdmin(req,res,next) {
  if (!req.session.user || req.session.user.role !== "admin") return res.status(403).json({error:"Admin access required."});
  next();
}
function validHttpUrl(value) {
  try { const u = new URL(value); return ["http:","https:"].includes(u.protocol); }
  catch { return false; }
}

async function ensureAdmin() {
  const email = process.env.ADMIN_EMAIL;
  const password = process.env.ADMIN_PASSWORD;
  if (!email || !password) {
    console.warn("Set ADMIN_EMAIL and ADMIN_PASSWORD in .env to create the admin account.");
    return;
  }
  const [found] = await pool.execute("SELECT id FROM users WHERE email=?", [email.toLowerCase()]);
  if (!found.length) {
    const hash = await bcrypt.hash(password,12);
    await pool.execute(
      "INSERT INTO users(name,email,password_hash,role) VALUES(?,?,?,'admin')",
      [process.env.ADMIN_NAME || "Admin",email.toLowerCase(),hash]
    );
    console.log("Initial admin created:",email);
  }
}

/*
  Runs every minute. Any active competition whose closing time has passed
  is closed and its highest-vote song is published as winner.
  If there is a tie, winner_song_id stays NULL and the admin can decide later.
*/
async function closeExpiredCompetitions() {
  const [expired] = await pool.execute(
    "SELECT id FROM weekly_competitions WHERE status='active' AND ends_at <= NOW()"
  );
  for (const item of expired) {
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const [rows] = await connection.execute(
        "SELECT id,status FROM weekly_competitions WHERE id=? FOR UPDATE",[item.id]
      );
      if (!rows.length || rows[0].status !== "active") {
        await connection.rollback(); continue;
      }
      const [counts] = await connection.execute(`
        SELECT song_id, COUNT(*) AS total
        FROM weekly_votes WHERE competition_id=?
        GROUP BY song_id ORDER BY total DESC`,[item.id]);
      let winnerId = null;
      if (counts.length && (counts.length === 1 || Number(counts[0].total) > Number(counts[1].total))) {
        winnerId = counts[0].song_id;
      }
      await connection.execute(
        "UPDATE weekly_competitions SET status='closed',winner_song_id=? WHERE id=?",
        [winnerId,item.id]
      );
      await connection.commit();
      console.log(`Weekly competition #${item.id} closed. Winner song: ${winnerId || "TIE/NO VOTES"}`);
    } catch(err) {
      await connection.rollback();
      console.error("Could not close weekly competition:",err);
    } finally { connection.release(); }
  }
}

app.get("/api/me",(req,res)=>res.json({user:req.session.user || null}));

app.post("/api/register",authLimiter,async(req,res)=>{
  try {
    const name=String(req.body.name||"").trim();
    const email=String(req.body.email||"").trim().toLowerCase();
    const password=String(req.body.password||"");
    if(name.length<2 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length<8)
      return res.status(400).json({error:"Enter your name, valid email and a password of at least 8 characters."});
    const hash=await bcrypt.hash(password,12);
    const [r]=await pool.execute("INSERT INTO users(name,email,password_hash) VALUES(?,?,?)",[name,email,hash]);
    req.session.user={id:r.insertId,name,email,role:"user"};
    res.status(201).json({user:req.session.user});
  } catch(err) {
    if(err.code==="ER_DUP_ENTRY") return res.status(409).json({error:"This email is already registered."});
    console.error(err);res.status(500).json({error:"Registration failed."});
  }
});

app.post("/api/login",authLimiter,async(req,res)=>{
  try {
    const email=String(req.body.email||"").trim().toLowerCase();
    const [rows]=await pool.execute("SELECT * FROM users WHERE email=?",[email]);
    if(!rows.length || !(await bcrypt.compare(String(req.body.password||""),rows[0].password_hash)))
      return res.status(401).json({error:"Incorrect email or password."});
    const u=rows[0];
    req.session.user={id:u.id,name:u.name,email:u.email,role:u.role};
    res.json({user:req.session.user});
  } catch(err) {console.error(err);res.status(500).json({error:"Login failed."});}
});

app.post("/api/logout",(req,res)=>req.session.destroy(()=>res.json({ok:true})));

app.get("/api/competition/current",async(req,res)=>{
  try {
    const [comps]=await pool.execute(`
      SELECT c.id,c.title,c.starts_at,c.ends_at,c.status,
        EXISTS(SELECT 1 FROM weekly_votes v WHERE v.competition_id=c.id AND v.user_id=?) AS has_voted,
        (SELECT song_id FROM weekly_votes v WHERE v.competition_id=c.id AND v.user_id=? LIMIT 1) AS my_vote
      FROM weekly_competitions c
      WHERE c.status='active' AND c.starts_at<=NOW() AND c.ends_at>NOW()
      ORDER BY c.id DESC LIMIT 1`,[req.session.user?.id||0,req.session.user?.id||0]);
    if(!comps.length) return res.json({competition:null});
    const c=comps[0];
    const [songs]=await pool.execute(`
      SELECT s.id,s.title,s.audio_url,s.cover_url,a.name AS artist,a.country,a.photo_url
      FROM weekly_competition_songs cs
      JOIN songs s ON s.id=cs.song_id
      JOIN artists a ON a.id=s.artist_id
      WHERE cs.competition_id=? ORDER BY s.title`,[c.id]);
    res.json({competition:{
      id:c.id,title:c.title,startsAt:c.starts_at,endsAt:c.ends_at,
      hasVoted:Boolean(c.has_voted),myVote:c.my_vote,
      songs:songs.map(s=>({id:s.id,title:s.title,audioUrl:s.audio_url,coverUrl:s.cover_url,
        artist:s.artist,country:s.country,photoUrl:s.photo_url}))
    }});
  } catch(err) {console.error(err);res.status(500).json({error:"Could not load this week's competition."});}
});

app.post("/api/competition/:id/vote",requireUser,voteLimiter,async(req,res)=>{
  const competitionId=Number(req.params.id),songId=Number(req.body.songId);
  if(!Number.isInteger(competitionId)||!Number.isInteger(songId)) return res.status(400).json({error:"Invalid vote."});
  try {
    const [active]=await pool.execute(`
      SELECT c.id FROM weekly_competitions c
      JOIN weekly_competition_songs cs ON cs.competition_id=c.id AND cs.song_id=?
      WHERE c.id=? AND c.status='active' AND c.starts_at<=NOW() AND c.ends_at>NOW()`,
      [songId,competitionId]);
    if(!active.length) return res.status(400).json({error:"This weekly competition is closed or the song is not competing."});
    await pool.execute("INSERT INTO weekly_votes(competition_id,user_id,song_id) VALUES(?,?,?)",
      [competitionId,req.session.user.id,songId]);
    res.json({ok:true,message:"Your one vote for this week has been counted."});
  } catch(err) {
    if(err.code==="ER_DUP_ENTRY") return res.status(409).json({error:"You have already voted this week. Only one vote per account is allowed."});
    console.error(err);res.status(500).json({error:"Could not record your vote."});
  }
});

app.get("/api/results",async(req,res)=>{
  try {
    const [rows]=await pool.execute(`
      SELECT c.id,c.title,c.starts_at,c.ends_at,c.status,c.winner_song_id,
        s.title AS winner_title,a.name AS winner_artist,a.country AS winner_country,
        (SELECT COUNT(*) FROM weekly_votes v WHERE v.competition_id=c.id) AS total_votes
      FROM weekly_competitions c
      LEFT JOIN songs s ON s.id=c.winner_song_id
      LEFT JOIN artists a ON a.id=s.artist_id
      WHERE c.status='closed' ORDER BY c.id DESC LIMIT 20`);
    res.json({results:rows});
  } catch(err) {console.error(err);res.status(500).json({error:"Could not load weekly winners."});}
});

app.get("/api/artists",async(req,res)=>{
  const [rows]=await pool.execute("SELECT id,name,country,photo_url FROM artists ORDER BY name");
  res.json({artists:rows});
});
app.get("/api/songs",async(req,res)=>{
  const [rows]=await pool.execute(`
    SELECT s.id,s.title,s.audio_url,s.cover_url,a.name AS artist
    FROM songs s JOIN artists a ON a.id=s.artist_id WHERE s.is_active=1 ORDER BY s.title`);
  res.json({songs:rows});
});

/* ADMIN */
app.get("/api/admin/artists",requireAdmin,async(req,res)=>{
  const [rows]=await pool.execute("SELECT id,name FROM artists ORDER BY name");
  res.json({artists:rows});
});
app.get("/api/admin/songs",requireAdmin,async(req,res)=>{
  const [rows]=await pool.execute(`
    SELECT s.id,s.title,a.name AS artist FROM songs s JOIN artists a ON a.id=s.artist_id
    WHERE s.is_active=1 ORDER BY s.title`);
  res.json({songs:rows});
});
app.get("/api/admin/competition/current",requireAdmin,async(req,res)=>{
  const [rows]=await pool.execute(`
    SELECT c.id,c.title,c.starts_at,c.ends_at,c.status,
      (SELECT COUNT(*) FROM weekly_votes v WHERE v.competition_id=c.id) AS total_votes
    FROM weekly_competitions c WHERE c.status='active' ORDER BY c.id DESC LIMIT 1`);
  if(!rows.length) return res.json({competition:null});
  const c=rows[0];
  const [stats]=await pool.execute(`
    SELECT s.id,s.title,a.name AS artist,COUNT(v.id) AS votes
    FROM weekly_competition_songs cs JOIN songs s ON s.id=cs.song_id
    JOIN artists a ON a.id=s.artist_id
    LEFT JOIN weekly_votes v ON v.competition_id=cs.competition_id AND v.song_id=s.id
    WHERE cs.competition_id=? GROUP BY s.id,s.title,a.name ORDER BY votes DESC`,[c.id]);
  res.json({competition:{...c,songs:stats}});
});
app.post("/api/admin/artists",requireAdmin,async(req,res)=>{
  try {
    const name=String(req.body.name||"").trim(),country=String(req.body.country||"").trim(),photoUrl=String(req.body.photoUrl||"").trim();
    if(name.length<2||(photoUrl&&!validHttpUrl(photoUrl))) return res.status(400).json({error:"Enter an artist name and a valid photo URL."});
    const [r]=await pool.execute("INSERT INTO artists(name,country,photo_url) VALUES(?,?,?)",[name,country,photoUrl]);
    res.status(201).json({id:r.insertId});
  } catch(err) {console.error(err);res.status(500).json({error:"Could not add artist."});}
});
app.post("/api/admin/songs",requireAdmin,async(req,res)=>{
  try {
    const artistId=Number(req.body.artistId),title=String(req.body.title||"").trim();
    const audioUrl=String(req.body.audioUrl||"").trim(),coverUrl=String(req.body.coverUrl||"").trim();
    if(!Number.isInteger(artistId)||!title||!validHttpUrl(audioUrl)||(coverUrl&&!validHttpUrl(coverUrl)))
      return res.status(400).json({error:"Select an artist, enter a song title and valid audio URL."});
    const [r]=await pool.execute("INSERT INTO songs(artist_id,title,audio_url,cover_url) VALUES(?,?,?,?)",[artistId,title,audioUrl,coverUrl]);
    res.status(201).json({id:r.insertId});
  } catch(err) {console.error(err);res.status(500).json({error:"Could not add song."});}
});
app.post("/api/admin/competitions",requireAdmin,async(req,res)=>{
  const title=String(req.body.title||"").trim();
  const songIds=[...new Set((Array.isArray(req.body.songIds)?req.body.songIds:[]).map(Number))];
  const startsAt=req.body.startsAt,endsAt=req.body.endsAt;
  if(title.length<3||songIds.length<2||songIds.some(id=>!Number.isInteger(id))||!startsAt||!endsAt)
    return res.status(400).json({error:"Enter a title, select at least two songs, and choose start/end dates."});
  const start=new Date(startsAt),end=new Date(endsAt);
  if(Number.isNaN(start.getTime())||Number.isNaN(end.getTime())||end<=start)
    return res.status(400).json({error:"The competition end time must be after its start time."});
  const connection=await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [active]=await connection.execute("SELECT id FROM weekly_competitions WHERE status='active' LIMIT 1 FOR UPDATE");
    if(active.length) {await connection.rollback();return res.status(409).json({error:"There is already an active competition. Close it before creating another."});}
    const placeholders=songIds.map(()=>"?").join(",");
    const [validSongs]=await connection.execute(`SELECT id FROM songs WHERE is_active=1 AND id IN (${placeholders})`,songIds);
    if(validSongs.length!==songIds.length) {await connection.rollback();return res.status(400).json({error:"One or more selected songs are unavailable."});}
    const [r]=await connection.execute(
      "INSERT INTO weekly_competitions(title,starts_at,ends_at,status) VALUES(?,?,?,'active')",
      [title,start.toISOString().slice(0,19).replace("T"," "),end.toISOString().slice(0,19).replace("T"," ")]
    );
    for(const songId of songIds) await connection.execute(
      "INSERT INTO weekly_competition_songs(competition_id,song_id) VALUES(?,?)",[r.insertId,songId]);
    await connection.commit();
    res.status(201).json({id:r.insertId,message:"Weekly competition created."});
  } catch(err) {await connection.rollback();console.error(err);res.status(500).json({error:"Could not create competition."});}
  finally {connection.release();}
});
app.post("/api/admin/competitions/:id/close",requireAdmin,async(req,res)=>{
  const id=Number(req.params.id);
  if(!Number.isInteger(id)) return res.status(400).json({error:"Invalid competition."});
  const connection=await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [c]=await connection.execute("SELECT id,status FROM weekly_competitions WHERE id=? FOR UPDATE",[id]);
    if(!c.length||c[0].status!=="active") {await connection.rollback();return res.status(404).json({error:"Active competition not found."});}
    const [counts]=await connection.execute(`
      SELECT song_id,COUNT(*) AS total FROM weekly_votes WHERE competition_id=?
      GROUP BY song_id ORDER BY total DESC`,[id]);
    let winnerId=null;
    if(counts.length&&(counts.length===1||Number(counts[0].total)>Number(counts[1].total))) winnerId=counts[0].song_id;
    await connection.execute("UPDATE weekly_competitions SET status='closed',winner_song_id=?,ends_at=LEAST(ends_at,NOW()) WHERE id=?",[winnerId,id]);
    await connection.commit();
    res.json({ok:true,winnerSongId:winnerId,message:winnerId?"Competition closed and winner published.":"Competition closed. There was a tie or no votes; select a winner manually in a future update."});
  } catch(err) {await connection.rollback();console.error(err);res.status(500).json({error:"Could not close competition."});}
  finally {connection.release();}
});

app.get("*",(req,res)=>res.sendFile(path.join(__dirname,"public","index.html")));

(async()=>{
  try {
    await pool.query("SELECT 1");
    await ensureAdmin();
    await closeExpiredCompetitions();
    cron.schedule("* * * * *",closeExpiredCompetitions,{timezone:TIME_ZONE});
    app.listen(PORT,()=>console.log(`WORLD MUSIC BATTLE running at http://localhost:${PORT} (${TIME_ZONE})`));
  } catch(err) {
    console.error("Database connection failed. Check MySQL and .env:",err.message);
    process.exit(1);
  }
})();
