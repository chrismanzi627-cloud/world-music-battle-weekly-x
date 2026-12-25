# WORLD MUSIC BATTLE — Weekly Competition

A bilingual (English/Kinyarwanda) weekly music contest. All selected songs compete during the same weekly competition. Each registered account may vote for **one song only per competition**. At the closing time, the server automatically closes voting and publishes the song with the most votes.

## Requirements

- Windows 10/11
- Node.js 18+ (LTS recommended)
- MySQL Server 8+ and MySQL Workbench
- Browser

## Install

Extract the ZIP. Open PowerShell in the `world-music-battle-weekly` folder.

```powershell
npm install
Copy-Item .env.example .env
```

Edit `.env`. Set a long unique `SESSION_SECRET`, your MySQL password if needed, and a strong admin email/password. `TIME_ZONE=Africa/Kigali` makes scheduled closing use Rwanda time.

## Database

Open MySQL Workbench, open `database.sql`, and execute it.

Alternatively, if the mysql command is in PATH:

```powershell
mysql -u root -p < database.sql
```

## Run

```powershell
npm run dev
```

Open `http://localhost:3000`.

Use `npm start` for normal start.

## Admin setup

The first server start creates the admin account using `ADMIN_EMAIL` and `ADMIN_PASSWORD` in `.env` if the email does not exist. Log in with those credentials and click ADMIN.

1. Add artists.
2. Add their songs. Audio URLs must be direct, browser-playable HTTP(S) audio files/streams.
3. Create a weekly competition: enter title, start and end date/time, then select all songs competing that week (minimum two).
4. Users create accounts/log in and each account can vote for one song only in that competition.
5. The server checks every minute. When the end time passes, it closes the competition and calculates the winner automatically.
6. If two or more songs tie for the highest number of votes, the app marks the competition closed without a winner. Admin must resolve the tie before announcing a champion; this starter does not yet include a manual tie-break screen.
7. Admin may also close early from the dashboard.

## Important behaviour

- One vote per account per weekly competition is enforced by a MySQL UNIQUE constraint on `(competition_id, user_id)`, not just browser JavaScript.
- Vote totals are not sent to public users while voting is open. Admin can see totals.
- The competition closes automatically at its configured end time. To make that Sunday, set the end date/time to Sunday at your chosen Rwanda time (e.g. 23:59). The app must remain running for its scheduled checker to execute.
- A future weekly competition is created by the admin after the current one. This version does not automatically create next week's competition.
- The YouTube button is a placeholder. Replace its URL in `public/index.html` with your official channel/live link.
- This is a starter MVP, not a fully audited public voting platform. For a public launch add email verification, stronger anti-bot controls, audit logging, backups, privacy/competition rules, HTTPS, and production session configuration.
- Use songs, recordings, artist photos and cover art only when you own them or have the necessary licences/permission.

## Project structure

```text
world-music-battle-weekly/
├── database.sql
├── server.js
├── package.json
├── .env.example
├── README.md
└── public/
    ├── index.html
    ├── css/style.css
    └── js/app.js
```
