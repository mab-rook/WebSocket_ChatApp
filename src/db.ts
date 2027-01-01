import mongoose from 'mongoose';

export function isId(value: unknown): value is string {
  return typeof value === 'string' && mongoose.isObjectIdOrHexString(value);
}

export function isDuplicateKey(err: unknown) {
  return err instanceof mongoose.mongo.MongoServerError && err.code === 11000;
}
