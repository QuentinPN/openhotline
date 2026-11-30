import nodemailer from 'nodemailer';
import { brandName } from './branding.js';
import { config } from './config.js';

/** Envoi d'e-mails (rapports mensuels, alertes). Sans SMTP_HOST, rien n'est envoyé.
 *  Sans SMTP_FROM, l'expéditeur porte le nom affiché en vigueur (Réglages > Apparence). */
export const smtpConfigured = () => !!config.smtp.host;

export async function sendMail(mail: {
  to: string[];
  subject: string;
  html: string;
  attachments?: { filename: string; content: string; contentType: string }[];
}) {
  if (!smtpConfigured()) throw new Error("L'envoi d'e-mails n'est pas configuré sur le serveur (SMTP)");
  const transport = nodemailer.createTransport({
    host: config.smtp.host,
    port: config.smtp.port,
    secure: config.smtp.port === 465,
    auth: config.smtp.user ? { user: config.smtp.user, pass: config.smtp.password } : undefined,
  });
  const from = config.smtp.from || { name: await brandName(), address: 'hotline@localhost' };
  await transport.sendMail({ from, ...mail });
}
