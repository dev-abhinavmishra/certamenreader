import { MongoClient } from 'mongodb';

// Production (Vercel and the Docker image set NODE_ENV=production) always uses
// a remote database: MONGO_URI or MONGODB_URI, or a variable that Vercel's
// MongoDB Atlas integration named with a prefix (for example
// ATLAS_MONGODB_URI). Anything else defaults to a MongoDB on this machine —
// LOCAL_MONGO_URI, or mongodb://127.0.0.1:27017 — so local runs never touch
// the live database. `npm run start:remote` (USE_REMOTE_DB=true) opts back into
// the remote database.
const useRemote = process.env.NODE_ENV === 'production' || process.env.USE_REMOTE_DB === 'true';
const remoteUri = process.env.MONGO_URI || process.env.MONGODB_URI ||
  Object.entries(process.env).find(([name, value]) => name.endsWith('_MONGODB_URI') && value)?.[1];
const uri = useRemote ? remoteUri : (process.env.LOCAL_MONGO_URI || 'mongodb://127.0.0.1:27017');
if (!uri) {
  throw new Error('MONGO_URI or MONGODB_URI environment variable is required');
}
// Serverless functions must fail fast instead of hanging until the platform
// kills the request. Keep the pool small so one function instance cannot use
// up the database connection limit.
const client = new MongoClient(uri, {
  serverSelectionTimeoutMS: 4000,
  connectTimeoutMS: 4000,
  maxPoolSize: 5
});
const isLocalDb = /^mongodb:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/.test(uri);

async function connectToDatabase (log = false) {
  await client.connect();

  if (log) {
    console.log(`connected to mongodb (${isLocalDb ? `LOCAL ${uri}` : 'remote'})`);
  }
}

async function closeDatabase () {
  await client.close();
}

try {
  await connectToDatabase(true);
} catch (err) {
  // Do not crash the function before a route can fall back to built-in data.
  // Later queries still try the connection and fail within the timeout above.
  console.error('Initial database connection failed:', err.message);
}

const sciencebowlreader = client.db('sciencebowlreader');
const accountInfo = client.db('account-info');

export {
  connectToDatabase,
  closeDatabase,
  sciencebowlreader,
  accountInfo
};
