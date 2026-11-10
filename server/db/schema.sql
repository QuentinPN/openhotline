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

-- v0.4 : sociétés clientes (société mère -> filiales) et rapports mensuels
CREATE TABLE IF NOT EXISTS companies (
  id            SERIAL PRIMARY KEY,
  name          TEXT NOT NULL,
  parent_id     INT REFERENCES companies(id) ON DELETE RESTRICT,  -- NULL = société mère (ou indépendante)
  phones        TEXT[] NOT NULL DEFAULT '{}',   -- standard(s) de la société (normalisés +33...)
  report_emails TEXT[] NOT NULL DEFAULT '{}',   -- destinataires du rapport mensuel (sociétés mères)
  notes         TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS companies_name_idx ON companies (lower(name));
CREATE INDEX IF NOT EXISTS companies_phones_idx ON companies USING GIN (phones);
CREATE INDEX IF NOT EXISTS companies_parent_idx ON companies (parent_id);

ALTER TABLE contacts ADD COLUMN IF NOT EXISTS company_id INT REFERENCES companies(id) ON DELETE SET NULL;
-- Reprise des sociétés saisies en texte libre avant la v0.4
INSERT INTO companies (name)
  SELECT DISTINCT trim(company) FROM contacts WHERE company_id IS NULL AND trim(coalesce(company, '')) <> ''
  ON CONFLICT DO NOTHING;
UPDATE contacts c SET company_id = co.id FROM companies co
  WHERE c.company_id IS NULL AND lower(trim(c.company)) = lower(co.name);

-- Rapports déjà envoyés automatiquement (un par société mère et par mois)
CREATE TABLE IF NOT EXISTS report_sends (
  company_id INT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  month      TEXT NOT NULL,                      -- AAAA-MM
  sent_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  recipients TEXT[] NOT NULL,
  PRIMARY KEY (company_id, month)
);

-- v0.5 : clients prioritaires
ALTER TABLE companies ADD COLUMN IF NOT EXISTS priority BOOLEAN NOT NULL DEFAULT FALSE; -- s'applique aussi aux filiales

-- v0.6 : révocation des jetons au changement de mot de passe (incrémenté par PUT /agents/:id/password)
ALTER TABLE agents ADD COLUMN IF NOT EXISTS token_version INT NOT NULL DEFAULT 0;

-- v0.6 : présence persistée (la pause survit à un redémarrage de l'API)
ALTER TABLE agents ADD COLUMN IF NOT EXISTS presence TEXT NOT NULL DEFAULT 'available';

-- B39 : la reprise des sociétés en texte libre ci-dessus ne doit s'appliquer qu'une fois.
-- Une fois les contacts rattachés, on vide l'ancien texte : une société supprimée n'est plus recréée au démarrage.
UPDATE contacts SET company = NULL WHERE company_id IS NOT NULL AND company IS NOT NULL;

-- B37 : agent qui tient l'appel à la fin (après transfert) ; agent_id reste le premier à avoir décroché
ALTER TABLE calls ADD COLUMN IF NOT EXISTS last_agent_id INT REFERENCES agents(id) ON DELETE SET NULL;
-- Rattrapage limité aux appels décrochés : un sortant non décroché garde last_agent_id NULL et n'est pas réécrit à chaque démarrage
UPDATE calls SET last_agent_id = agent_id WHERE last_agent_id IS NULL AND agent_id IS NOT NULL AND answered_at IS NOT NULL;

-- v0.7 : 2FA TOTP (secret en attente tant que l'agent n'a pas saisi un premier code valide) et passkeys WebAuthn
ALTER TABLE agents ADD COLUMN IF NOT EXISTS totp_secret TEXT;
ALTER TABLE agents ADD COLUMN IF NOT EXISTS totp_pending_secret TEXT;
ALTER TABLE agents ADD COLUMN IF NOT EXISTS totp_enabled BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE agents ADD COLUMN IF NOT EXISTS totp_last_step BIGINT; -- dernier pas TOTP accepté (anti-rejeu)
CREATE TABLE IF NOT EXISTS agent_recovery_codes (
  id SERIAL PRIMARY KEY,
  agent_id INT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL, -- sha256 du code normalisé
  used_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS agent_recovery_codes_agent_idx ON agent_recovery_codes (agent_id);
CREATE TABLE IF NOT EXISTS agent_passkeys (
  id TEXT PRIMARY KEY, -- identifiant du credential en base64url
  agent_id INT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  public_key BYTEA NOT NULL,
  counter BIGINT NOT NULL DEFAULT 0,
  transports TEXT[],
  name TEXT NOT NULL DEFAULT 'Passkey',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS agent_passkeys_agent_idx ON agent_passkeys (agent_id);
