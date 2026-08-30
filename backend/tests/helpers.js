require('dotenv').config();
const fetch = require('node-fetch');
const { buildServer } = require('../src/server');

const JWT_SECRET = process.env.JWT_SECRET || 'devboard-test-secret';

async function startTestServer() {
  const { httpServer, pool, close } = await buildServer({
    databaseUrl: process.env.TEST_DATABASE_URL,
    jwtSecret: JWT_SECRET,
  });

  await new Promise((resolve) => httpServer.listen(0, resolve));
  const port = httpServer.address().port;
  const url = `http://localhost:${port}/graphql`;
  const wsUrl = `ws://localhost:${port}/graphql`;

  return { url, wsUrl, pool, close, jwtSecret: JWT_SECRET };
}

async function resetDb(pool) {
  await pool.query('TRUNCATE TABLE cards, columns, boards, users RESTART IDENTITY CASCADE');
}

async function gql(url, { query, variables, token }) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({ query, variables }),
  });
  return res.json();
}

async function registerAndLogin(url, email, name = 'Test User', password = 'hunter22') {
  const res = await gql(url, {
    query: `
      mutation Register($email: String!, $password: String!, $name: String!) {
        register(email: $email, password: $password, name: $name) {
          token
          user { id email name }
        }
      }
    `,
    variables: { email, password, name },
  });
  if (res.errors) {
    throw new Error(`registerAndLogin failed: ${JSON.stringify(res.errors)}`);
  }
  return res.data.register;
}

module.exports = { startTestServer, resetDb, gql, registerAndLogin };
