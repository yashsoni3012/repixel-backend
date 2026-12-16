import mongoose from 'mongoose';
import env from './env.js';
import logger from '../utils/logger.js';

let transactionSupported = null;

export function sanitizeMongoUri(rawUri) {
  const trimmed = String(rawUri || '').trim().replace(/^['"]|['"]$/g, '');
  const schemeMatch = trimmed.match(/^(mongodb(?:\+srv)?:\/\/)(.+)$/i);
  if (!schemeMatch) return trimmed;

  const [, scheme, rest] = schemeMatch;
  const slashIdx = rest.indexOf('/');
  const queryIdx = rest.indexOf('?');
  const splitIdx =
    slashIdx !== -1 && queryIdx !== -1
      ? Math.min(slashIdx, queryIdx)
      : slashIdx !== -1
        ? slashIdx
        : queryIdx;

  const authority = splitIdx === -1 ? rest : rest.slice(0, splitIdx);
  const suffix = splitIdx === -1 ? '' : rest.slice(splitIdx);
  const lastAt = authority.lastIndexOf('@');

  if (lastAt === -1) return trimmed;

  const creds = authority.slice(0, lastAt);
  const host = authority.slice(lastAt + 1);
  if (!creds.includes('@')) return trimmed;

  const encodedCreds = creds.replace(/@/g, '%40');
  return `${scheme}${encodedCreds}@${host}${suffix}`;
}

export async function connectDatabase() {
  mongoose.set('strictQuery', true);

  mongoose.connection.on('connected', () => {
    logger.info('MongoDB connection established');
  });

  mongoose.connection.on('error', (error) => {
    logger.error('MongoDB connection error', { message: error.message });
  });

  mongoose.connection.on('disconnected', () => {
    logger.warn('MongoDB disconnected');
  });

  await mongoose.connect(sanitizeMongoUri(env.mongoUri), {
    maxPoolSize: 20,
    minPoolSize: 2,
    serverSelectionTimeoutMS: 10000,
    socketTimeoutMS: 45000,
  });

  await detectTransactionSupport();
  return mongoose.connection;
}

export async function detectTransactionSupport() {
  try {
    if (mongoose.connection.readyState !== 1) {
      transactionSupported = false;
      return false;
    }

    const admin = mongoose.connection.db.admin();
    const hello = await admin.command({ hello: 1 });
    transactionSupported = Boolean(hello?.setName || hello?.msg === 'isdbgrid');
    logger.info('MongoDB transaction capability detected', {
      supportsTransactions: transactionSupported,
    });
    return transactionSupported;
  } catch (error) {
    transactionSupported = false;
    logger.warn('Could not determine MongoDB replica set status; falling back to non-session writes when needed', {
      message: error.message,
    });
    return false;
  }
}

export function isTransactionSupported() {
  return Boolean(transactionSupported);
}

/**
 * Executes a callback inside a MongoDB transaction if the connected cluster
 * supports multi-document ACID transactions (replica set / Atlas / mongos).
 * On standalone local MongoDB instances, runs without a session while preserving
 * atomic single-document guarantees via conditional updates.
 */
export async function withTransaction(work) {
  if (!transactionSupported) {
    return work(null);
  }

  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      result = await work(session);
    });
    return result;
  } catch (error) {
    const msg = error?.message || '';
    if (msg.includes('Transaction numbers are only allowed on a replica set')) {
      transactionSupported = false;
      logger.warn('Standalone MongoDB detected during transaction; retrying without session');
      return work(null);
    }
    throw error;
  } finally {
    await session.endSession();
  }
}

export async function disconnectDatabase() {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
}
