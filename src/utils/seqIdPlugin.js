import Counter from '../models/Counter.js';

export function seqIdPlugin(schema, counterName) {
  schema.add({
    _id: {
      type: Number,
    },
  });

  schema.pre('validate', async function assignNumericId(next) {
    if (!this.isNew || typeof this._id === 'number') {
      return next();
    }

    try {
      const session = typeof this.$session === 'function' ? this.$session() : null;
      const counter = await Counter.findByIdAndUpdate(
        counterName,
        { $inc: { seq: 1 } },
        {
          new: true,
          upsert: true,
          ...(session ? { session } : {}),
        }
      );
      this._id = counter.seq;
      return next();
    } catch (error) {
      return next(error);
    }
  });
}

/**
 * Synchronizes Counter.seq for all numeric-_id collections on startup.
 */
export async function syncNumericCounters(modelEntries = []) {
  for (const { model, counterName } of modelEntries) {
    const highestDoc = await model
      .findOne({ _id: { $type: 'number' } })
      .sort({ _id: -1 })
      .select('_id')
      .lean();

    const maxId = highestDoc?._id || 0;

    await Counter.findByIdAndUpdate(
      counterName,
      { $max: { seq: maxId } },
      { upsert: true, new: true }
    );
  }
}
