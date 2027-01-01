import dotenv from 'dotenv';
import mongoose from 'mongoose';
import { createServer } from './app.ts';

dotenv.config({ quiet: true });
const { MONGO_URI, SESSION_SECRET, PORT = '3000' } = process.env;

async function start() {
  if (!MONGO_URI || !SESSION_SECRET) {
    throw new Error('MONGO_URI and SESSION_SECRET must be set, see .env.example');
  }

  await mongoose.connect(MONGO_URI);
  const { server, close } = await createServer({ sessionSecret: SESSION_SECRET });

  server.listen(PORT, () => {
    console.log(`Listening on http://localhost:${PORT}`);
  });

  const stop = async () => {
    await close();
    await mongoose.disconnect();
    process.exit(0);
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

start().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
