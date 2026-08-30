/* Runs migrations/*.sql (in filename order) against DATABASE_URL, or
 * TEST_DATABASE_URL when invoked with --test. */
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { Client } = require('pg');

async function main() {
  const useTest = process.argv.includes('--test');
  const connectionString = useTest
    ? process.env.TEST_DATABASE_URL
    : process.env.DATABASE_URL;

  if (!connectionString) {
    throw new Error(
      `${useTest ? 'TEST_DATABASE_URL' : 'DATABASE_URL'} is not set (check .env)`
    );
  }

  const client = new Client({ connectionString });
  await client.connect();

  const dir = path.join(__dirname, '..', 'migrations');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();

  console.log(`Running ${files.length} migration(s) against ${useTest ? 'TEST' : 'DEV'} database...`);
  for (const file of files) {
    const sql = fs.readFileSync(path.join(dir, file), 'utf8');
    console.log(` -> ${file}`);
    await client.query(sql);
  }

  await client.end();
  console.log('Migrations complete.');
}

main().catch((err) => {
  console.error('Migration failed:', err);
  process.exit(1);
});
