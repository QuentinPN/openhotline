// Pile Docker du banc de test : seule source des ports, adresses et commandes docker compose.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const E2E_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(E2E_DIR, '..');
const ENV_FILE = path.join(E2E_DIR, '.env.e2e');

const PROJECT = 'openhotline-e2e';
const WEB_PORT = 18080;
/** Réseau Docker fixe : l'IP de SIPp doit être connue d'Asterisk au démarrage (« ligne OVH »). */
const SUBNET = '172.30.99.0/24';
const SIPP_IP = '172.30.99.10';

export const BASE_URL = `http://localhost:${WEB_PORT}`;
export const API_URL = `${BASE_URL}/api`;
export const ADMIN_USERNAME = 'admin';
/** Numéro de la hotline (appelé par SIPp, présenté en sortie par Asterisk) */
export const HOTLINE_NUMBER = '0100000000';

/** Secret de test fort (l'API refuse les secrets faibles en production) */
const strongSecret = () => randomBytes(24).toString('hex');

/** Commande `docker compose` du banc ; résout avec la sortie, rejette si le code de sortie est non nul. */
export function compose(args: string[], input?: string): Promise<string> {
  const all = ['compose', '-p', PROJECT, '--env-file', ENV_FILE, '-f', path.join(ROOT, 'docker-compose.yml'), '-f', path.join(E2E_DIR, 'docker-compose.e2e.yml'), '--profile', 'prod', ...args];
  return new Promise((resolve, reject) => {
    const child = spawn('docker', all, { cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(`docker compose ${args.join(' ')} : code ${code}\n${out.slice(-4000)}`))));
    child.stdin.end(input ?? '');
  });
}

/**
 * Écrit les variables de la pile (secrets neufs à chaque lancement) et renvoie le mot de passe administrateur.
 * Le fichier remplace le .env de la racine : un .env de développement ne fuit pas dans le banc.
 */
export function writeStackEnv(): string {
  const adminPassword = strongSecret();
  const vars: Record<string, string> = {
    DB_PASSWORD: strongSecret(),
    JWT_SECRET: strongSecret(),
    INTERNAL_TOKEN: strongSecret(),
    AMI_USER: 'openhotline',
    AMI_PASSWORD: strongSecret(),
    ADMIN_USERNAME,
    ADMIN_PASSWORD: adminPassword,
    // Ligne OVH simulée : SIPp
    OVH_SIP_USER: 'e2e',
    OVH_SIP_PASSWORD: strongSecret(),
    OVH_SIP_DOMAIN: SIPP_IP,
    OVH_NUMBER: HOTLINE_NUMBER,
    PUBLIC_IP: '',
    // Une seule origine pour le navigateur : Caddy (même routage qu'en production)
    DOMAIN: ':80',
    CORS_ORIGIN: BASE_URL,
    VITE_API_URL: API_URL,
    SIP_WS_URL: `${BASE_URL.replace(/^http/, 'ws')}/sip`,
    SIP_DOMAIN: 'localhost',
    E2E_WEB_PORT: String(WEB_PORT),
    E2E_SUBNET: SUBNET,
    E2E_SIPP_IP: SIPP_IP,
  };
  writeFileSync(ENV_FILE, Object.entries(vars).map(([k, v]) => `${k}=${v}`).join('\n') + '\n');
  return adminPassword;
}
