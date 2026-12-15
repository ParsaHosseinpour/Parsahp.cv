-- CALIBRATE (parsahp.cv) D1 initial schema
-- Permanent archive for shareable calibration slips and daily aggregate rollups

CREATE TABLE IF NOT EXISTS share_slips (
  share_id TEXT PRIMARY KEY,
  date_utc TEXT NOT NULL,
  day_number INTEGER NOT NULL,
  total_score INTEGER NOT NULL,
  percentile REAL NOT NULL,
  rounds_json TEXT NOT NULL,
  country TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_share_slips_date_utc ON share_slips(date_utc);
CREATE INDEX IF NOT EXISTS idx_share_slips_created_at ON share_slips(created_at DESC);

CREATE TABLE IF NOT EXISTS daily_rollups (
  date_utc TEXT PRIMARY KEY,
  plays_count INTEGER NOT NULL DEFAULT 0,
  mean_score REAL NOT NULL DEFAULT 0,
  top_score INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_daily_rollups_updated_at ON daily_rollups(updated_at DESC);
