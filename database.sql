CREATE DATABASE IF NOT EXISTS world_music_battle
  CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE world_music_battle;

CREATE TABLE IF NOT EXISTS users (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  email VARCHAR(190) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  role ENUM('user','admin') NOT NULL DEFAULT 'user',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS artists (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(150) NOT NULL,
  country VARCHAR(100) DEFAULT '',
  photo_url VARCHAR(500) DEFAULT '',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS songs (
  id INT AUTO_INCREMENT PRIMARY KEY,
  artist_id INT NOT NULL,
  title VARCHAR(180) NOT NULL,
  audio_url VARCHAR(1000) NOT NULL,
  cover_url VARCHAR(500) DEFAULT '',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_song_artist FOREIGN KEY (artist_id) REFERENCES artists(id)
);

CREATE TABLE IF NOT EXISTS weekly_competitions (
  id INT AUTO_INCREMENT PRIMARY KEY,
  title VARCHAR(180) NOT NULL,
  starts_at DATETIME NOT NULL,
  ends_at DATETIME NOT NULL,
  status ENUM('scheduled','active','closed') NOT NULL DEFAULT 'active',
  winner_song_id INT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_weekly_winner FOREIGN KEY (winner_song_id) REFERENCES songs(id),
  INDEX idx_week_status_dates (status, starts_at, ends_at)
);

CREATE TABLE IF NOT EXISTS weekly_competition_songs (
  competition_id INT NOT NULL,
  song_id INT NOT NULL,
  PRIMARY KEY (competition_id, song_id),
  CONSTRAINT fk_wcs_comp FOREIGN KEY (competition_id) REFERENCES weekly_competitions(id) ON DELETE CASCADE,
  CONSTRAINT fk_wcs_song FOREIGN KEY (song_id) REFERENCES songs(id)
);

CREATE TABLE IF NOT EXISTS weekly_votes (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  competition_id INT NOT NULL,
  user_id INT NOT NULL,
  song_id INT NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY one_vote_per_user_per_week (competition_id, user_id),
  INDEX idx_weekly_vote_song (competition_id, song_id),
  CONSTRAINT fk_wv_comp FOREIGN KEY (competition_id) REFERENCES weekly_competitions(id) ON DELETE CASCADE,
  CONSTRAINT fk_wv_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT fk_wv_song FOREIGN KEY (song_id) REFERENCES songs(id)
);
