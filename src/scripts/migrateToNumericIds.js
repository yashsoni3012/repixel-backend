import mongoose from 'mongoose';
import env from '../config/env.js';
import { connectDatabase, disconnectDatabase } from '../config/db.js';
import logger from '../utils/logger.js';

const COLLECTIONS = [
  'users',
  'admins',
  'subscriptionplans',
  'subscriptions',
  'images',
  'processingjobs',
  'credittransactions',
  'payments',
  'complaints',
  'coupons',
  'activitylogs',
  'aimodels',
  'systemsettings',
  'refreshtokens',
];

function isPositiveInt(val) {
  return typeof val === 'number' && Number.isInteger(val) && val > 0;
}

function buildCollectionIdMap(docs) {
  const map = new Map();
  const used = new Set();

  for (const doc of docs) {
    if (isPositiveInt(doc._id) && !used.has(doc._id)) {
      used.add(doc._id);
      map.set(String(doc._id), doc._id);
    } else if (isPositiveInt(doc.seqId) && !used.has(doc.seqId)) {
      used.add(doc.seqId);
      map.set(String(doc._id), doc.seqId);
    }
  }

  let nextId = 1;
  for (const doc of docs) {
    const key = String(doc._id);
    if (!map.has(key)) {
      while (used.has(nextId)) {
        nextId += 1;
      }
      used.add(nextId);
      map.set(key, nextId);
      nextId += 1;
    }
  }

  let maxId = 0;
  for (const id of used) {
    if (id > maxId) maxId = id;
  }

  return { map, maxId };
}

function remapId(val, map, contextLabel) {
  if (val === null || val === undefined) return null;
  if (isPositiveInt(val) && (!map || map.size === 0 || map.has(String(val)))) {
    return map?.get(String(val)) ?? val;
  }
  const mapped = map?.get(String(val));
  if (mapped !== undefined) return mapped;
  logger.warn(`Unmapped reference in ${contextLabel}: ${String(val)}`);
  return null;
}

function resolveReferenceCollection(referenceType) {
  switch (referenceType) {
    case 'ProcessingJob':
      return 'processingjobs';
    case 'Payment':
      return 'payments';
    case 'Subscription':
      return 'subscriptions';
    case 'Admin':
      return 'admins';
    case 'User':
      return 'users';
    case 'Image':
      return 'images';
    case 'SubscriptionPlan':
      return 'subscriptionplans';
    case 'Complaint':
      return 'complaints';
    case 'Coupon':
      return 'coupons';
    case 'AIModel':
      return 'aimodels';
    default:
      return null;
  }
}

function transformDocument(collectionName, doc, idMaps) {
  const ownMap = idMaps[collectionName];
  const nextDoc = { ...doc };
  nextDoc._id = ownMap.get(String(doc._id));
  delete nextDoc.seqId;

  switch (collectionName) {
    case 'users':
      nextDoc.subscription = remapId(
        doc.subscription,
        idMaps.subscriptions,
        'users.subscription'
      );
      break;

    case 'admins':
      nextDoc.createdBy = remapId(doc.createdBy, idMaps.admins, 'admins.createdBy');
      break;

    case 'subscriptions':
      nextDoc.user = remapId(doc.user, idMaps.users, 'subscriptions.user');
      nextDoc.plan = remapId(
        doc.plan,
        idMaps.subscriptionplans,
        'subscriptions.plan'
      );
      nextDoc.lastPayment = remapId(
        doc.lastPayment,
        idMaps.payments,
        'subscriptions.lastPayment'
      );
      break;

    case 'images':
      nextDoc.user = remapId(doc.user, idMaps.users, 'images.user');
      nextDoc.parentImage = remapId(
        doc.parentImage,
        idMaps.images,
        'images.parentImage'
      );
      nextDoc.processingJob = remapId(
        doc.processingJob,
        idMaps.processingjobs,
        'images.processingJob'
      );
      break;

    case 'processingjobs':
      nextDoc.user = remapId(doc.user, idMaps.users, 'processingjobs.user');
      nextDoc.originalImage = remapId(
        doc.originalImage,
        idMaps.images,
        'processingjobs.originalImage'
      );
      nextDoc.outputImage = remapId(
        doc.outputImage,
        idMaps.images,
        'processingjobs.outputImage'
      );
      break;

    case 'credittransactions': {
      nextDoc.user = remapId(doc.user, idMaps.users, 'credittransactions.user');
      nextDoc.performedByAdmin = remapId(
        doc.performedByAdmin,
        idMaps.admins,
        'credittransactions.performedByAdmin'
      );
      const refCol = resolveReferenceCollection(doc.referenceType);
      if (refCol && doc.referenceId !== null && doc.referenceId !== undefined) {
        nextDoc.referenceId = remapId(
          doc.referenceId,
          idMaps[refCol],
          `credittransactions.referenceId(${doc.referenceType})`
        );
      } else {
        nextDoc.referenceId = null;
      }
      break;
    }

    case 'payments':
      nextDoc.user = remapId(doc.user, idMaps.users, 'payments.user');
      nextDoc.plan = remapId(doc.plan, idMaps.subscriptionplans, 'payments.plan');
      nextDoc.subscription = remapId(
        doc.subscription,
        idMaps.subscriptions,
        'payments.subscription'
      );
      nextDoc.coupon = remapId(doc.coupon, idMaps.coupons, 'payments.coupon');
      if (doc.refund && typeof doc.refund === 'object') {
        nextDoc.refund = {
          ...doc.refund,
          initiatedBy: remapId(
            doc.refund.initiatedBy,
            idMaps.admins,
            'payments.refund.initiatedBy'
          ),
        };
      }
      break;

    case 'complaints':
      nextDoc.user = remapId(doc.user, idMaps.users, 'complaints.user');
      nextDoc.relatedJob = remapId(
        doc.relatedJob,
        idMaps.processingjobs,
        'complaints.relatedJob'
      );
      nextDoc.relatedPayment = remapId(
        doc.relatedPayment,
        idMaps.payments,
        'complaints.relatedPayment'
      );
      nextDoc.assignedAdmin = remapId(
        doc.assignedAdmin,
        idMaps.admins,
        'complaints.assignedAdmin'
      );
      if (Array.isArray(doc.replies)) {
        nextDoc.replies = doc.replies.map((reply) => {
          const targetCol = reply.senderType === 'admin' ? 'admins' : 'users';
          const cleaned = {
            ...reply,
            senderId: remapId(
              reply.senderId,
              idMaps[targetCol],
              'complaints.replies.senderId'
            ),
          };
          delete cleaned._id;
          return cleaned;
        });
      }
      break;

    case 'coupons':
      nextDoc.createdBy = remapId(doc.createdBy, idMaps.admins, 'coupons.createdBy');
      break;

    case 'activitylogs': {
      if (doc.actorId !== null && doc.actorId !== undefined) {
        const actorCol = doc.actorType === 'admin' ? 'admins' : 'users';
        nextDoc.actorId = remapId(
          doc.actorId,
          idMaps[actorCol],
          'activitylogs.actorId'
        );
      }
      const resCol = resolveReferenceCollection(doc.resourceType);
      if (resCol && doc.resourceId) {
        const mappedResourceId = idMaps[resCol]?.get(String(doc.resourceId));
        if (mappedResourceId !== undefined) {
          nextDoc.resourceId = String(mappedResourceId);
        }
      }
      break;
    }

    case 'aimodels':
      nextDoc.updatedBy = remapId(doc.updatedBy, idMaps.admins, 'aimodels.updatedBy');
      break;

    case 'systemsettings':
      nextDoc.updatedBy = remapId(
        doc.updatedBy,
        idMaps.admins,
        'systemsettings.updatedBy'
      );
      break;

    case 'refreshtokens': {
      const targetCol = doc.subjectModel === 'Admin' ? 'admins' : 'users';
      nextDoc.subjectId = remapId(
        doc.subjectId,
        idMaps[targetCol],
        'refreshtokens.subjectId'
      );
      break;
    }

    default:
      break;
  }

  return nextDoc;
}

async function migrate() {
  if (!env.mongoUri) {
    throw new Error('MONGODB_URI is required');
  }

  await connectDatabase();
  const db = mongoose.connection.db;

  const rawByCollection = {};
  const idMaps = {};
  const maxByCollection = {};

  for (const name of COLLECTIONS) {
    const col = db.collection(name);
    const docs = await col.find({}).sort({ createdAt: 1, _id: 1 }).toArray();
    rawByCollection[name] = docs;
    const { map, maxId } = buildCollectionIdMap(docs);
    idMaps[name] = map;
    maxByCollection[name] = maxId;
  }

  for (const name of COLLECTIONS) {
    const docs = rawByCollection[name];
    if (docs.length > 0) {
      const transformed = docs.map((doc) => transformDocument(name, doc, idMaps));
      const col = db.collection(name);
      await col.deleteMany({});
      await col.insertMany(transformed, { ordered: true });
    }

    await db.collection('counters').updateOne(
      { _id: name },
      { $set: { seq: maxByCollection[name] || 0 } },
      { upsert: true }
    );

    logger.info(
      `Migrated collection ${name}: ${docs.length} document(s), counter=${maxByCollection[name] || 0}`
    );
  }

  // Verify no ObjectId _ids remain
  for (const name of COLLECTIONS) {
    const col = db.collection(name);
    const nonNumericCount = await col.countDocuments({ _id: { $not: { $type: 'number' } } });
    if (nonNumericCount > 0) {
      throw new Error(`Verification failed: ${name} still has ${nonNumericCount} non-numeric _id(s)`);
    }
  }

  logger.info('Numeric _id migration completed and verified successfully');
  await disconnectDatabase();
}

migrate().catch(async (error) => {
  logger.error('Numeric _id migration failed', { error: error.message });
  await disconnectDatabase().catch(() => {});
  process.exit(1);
});
