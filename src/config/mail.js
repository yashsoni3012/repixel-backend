import nodemailer from 'nodemailer';
import env from './env.js';

let transporter = null;

export function isMailConfigured() {
  return Boolean(env.smtp.host && env.smtp.user && env.smtp.password);
}

export function getMailTransporter() {
  if (!isMailConfigured()) {
    return null;
  }

  if (!transporter) {
    transporter = nodemailer.createTransport({
      host: env.smtp.host,
      port: env.smtp.port,
      secure: env.smtp.port === 465,
      auth: {
        user: env.smtp.user,
        pass: env.smtp.password,
      },
    });
  }

  return transporter;
}
