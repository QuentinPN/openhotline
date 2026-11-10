import nodemailer from 'nodemailer';
import { config } from './config.js';

/** Envoi d'e-mails (rapports mensuels, alertes). Sans SMTP_HOST, rien n'est envoyé. */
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
  await transport.sendMail({ from: config.smtp.from, ...mail });
}
