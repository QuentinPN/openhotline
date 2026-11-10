-- OpenHotline - schéma (idempotent, exécuté au démarrage de l'API)

CREATE TABLE IF NOT EXISTS agents (
  id            SERIAL PRIMARY KEY,
  username      TEXT NOT NULL UNIQUE,          -- aussi l'identifiant SIP
  display_name  TEXT NOT NULL,
  password_hash TEXT NOT NULL,                 -- mot de passe de connexion à l'appli
  sip_password  TEXT NOT NULL,                 -- généré, jamais saisi par l'utilisateur
  is_admin      BOOLEAN NOT NULL DEFAULT FALSE,
  active        BOOLEAN NOT NULL DEFAULT TRUE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS contacts (
  id          SERIAL PRIMARY KEY,
  name        TEXT NOT NULL,
  company     TEXT,
  phones      TEXT[] NOT NULL DEFAULT '{}',    -- numéros normalisés (+33...)
  email       TEXT,
  notes       TEXT,
  created_by  INT REFERENCES agents(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS contacts_phones_idx ON contacts USING GIN (phones);

CREATE TABLE IF NOT EXISTS calls (
  id           SERIAL PRIMARY KEY,
  linkedid     TEXT NOT NULL UNIQUE,           -- identifiant d'appel Asterisk
  direction    TEXT NOT NULL CHECK (direction IN ('inbound', 'outbound')),
  number       TEXT,                           -- correspondant externe (normalisé)
  agent_id     INT REFERENCES agents(id) ON DELETE SET NULL, -- qui a décroché / qui a appelé
  status       TEXT NOT NULL DEFAULT 'ringing'
               CHECK (status IN ('ringing', 'answered', 'missed', 'failed')),
  started_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  answered_at  TIMESTAMPTZ,
  ended_at     TIMESTAMPTZ,
  wait_sec     INT,                            -- temps avant décroché (ou abandon)
  duration_sec INT,                            -- durée de conversation
  callback_by  INT REFERENCES agents(id) ON DELETE SET NULL, -- appel manqué traité par
  callback_at  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS calls_started_idx ON calls (started_at DESC);
CREATE INDEX IF NOT EXISTS calls_number_idx ON calls (number);

CREATE TABLE IF NOT EXISTS call_notes (
  id         SERIAL PRIMARY KEY,
  call_id    INT NOT NULL REFERENCES calls(id) ON DELETE CASCADE,
  agent_id   INT REFERENCES agents(id) ON DELETE SET NULL,
  body       TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS call_notes_call_idx ON call_notes (call_id);

-- Réglages de la hotline (horaires, messagerie...) : une ligne JSON par clé
CREATE TABLE IF NOT EXISTS settings (
  key        TEXT PRIMARY KEY,
  value      JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- v0.2 : appels hors horaires et messages vocaux
ALTER TABLE calls ADD COLUMN IF NOT EXISTS after_hours   BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE calls ADD COLUMN IF NOT EXISTS voicemail_sec INT;    -- durée du message vocal laissé

-- v0.3 : prise en charge des rappels et catégories d'appel
ALTER TABLE calls ADD COLUMN IF NOT EXISTS assigned_to INT REFERENCES agents(id) ON DELETE SET NULL; -- "je m'en occupe"
ALTER TABLE calls ADD COLUMN IF NOT EXISTS assigned_at TIMESTAMPTZ;
ALTER TABLE calls ADD COLUMN IF NOT EXISTS category    TEXT;
CREATE INDEX IF NOT EXISTS calls_category_idx ON calls (category);
