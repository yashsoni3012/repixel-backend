import env from '../config/env.js';
import { getMailTransporter, isMailConfigured } from '../config/mail.js';
import logger from '../utils/logger.js';

export async function sendEmail({ to, subject, html, text }) {
  if (!isMailConfigured()) {
    logger.info('SMTP not configured; skipping outbound email dispatch', {
      to,
      subject,
    });
    return { sent: false, reason: 'smtp_not_configured' };
  }

  const transporter = getMailTransporter();
  const info = await transporter.sendMail({
    from: env.smtp.from,
    to,
    subject,
    text,
    html,
  });

  logger.info('Email dispatched', { to, subject, messageId: info.messageId });
  return { sent: true, messageId: info.messageId };
}

export async function sendVerificationEmail(user, rawToken) {
  const verifyUrl = `${env.clientUrl}/verify-email?token=${encodeURIComponent(rawToken)}`;
  return sendEmail({
    to: user.email,
    subject: 'Verify your RePixel account',
    text: `Hello ${user.fullName},\n\nPlease verify your email by opening: ${verifyUrl}\nThis link expires in 24 hours.`,
    html: `<p>Hello ${user.fullName},</p><p>Please verify your email address for RePixel by clicking <a href="${verifyUrl}">Verify Email</a>.</p><p>This link expires in 24 hours.</p>`,
  });
}

export async function sendPasswordResetEmail(user, rawToken) {
  const resetUrl = `${env.clientUrl}/reset-password?token=${encodeURIComponent(rawToken)}`;
  return sendEmail({
    to: user.email,
    subject: 'Reset your RePixel password',
    text: `Hello ${user.fullName},\n\nReset your password using this link: ${resetUrl}\nThis link expires in 1 hour. If you did not request this, ignore this email.`,
    html: `<p>Hello ${user.fullName},</p><p>You requested a password reset. Click <a href="${resetUrl}">Reset Password</a> to continue.</p><p>This link expires in 1 hour. If you did not request this, please ignore this email.</p>`,
  });
}

export async function sendPaymentReceiptEmail(user, payment) {
  return sendEmail({
    to: user.email,
    subject: `RePixel Payment Receipt - ${payment.currency} ${payment.amount}`,
    text: `Hello ${user.fullName},\n\nYour payment of ${payment.currency} ${payment.amount} (${payment.purpose}) has been verified. Receipt: ${payment.receipt}.`,
    html: `<p>Hello ${user.fullName},</p><p>Your payment of <strong>${payment.currency} ${payment.amount}</strong> for <strong>${payment.purpose}</strong> has been verified.</p><p>Receipt ID: ${payment.receipt}</p>`,
  });
}
