import { register } from 'module';

// Import this, then import() the code under test: anything that asks for
// database/databases.js, which connects to MongoDB, gets fake-database.js.
const fake = new URL('./fake-database.js', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`
  export async function resolve (specifier, context, next) {
    return specifier.endsWith('/databases.js') ? { url: ${JSON.stringify(fake)}, shortCircuit: true } : next(specifier, context);
  }
`));

// Pictures are switched off unless a run asks for them; their tests need them.
process.env.PROFILE_PICTURES_LOCAL = 'true';
