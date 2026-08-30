const express = require('express');
const http = require('http');
const cors = require('cors');
const bodyParser = require('body-parser');
const { ApolloServer } = require('@apollo/server');
const { expressMiddleware } = require('@apollo/server/express4');
const { ApolloServerPluginDrainHttpServer } = require('@apollo/server/plugin/drainHttpServer');
const { WebSocketServer } = require('ws');
const { useServer } = require('graphql-ws/lib/use/ws');
const { makeExecutableSchema } = require('@graphql-tools/schema');

const { typeDefs } = require('./schema');
const { resolvers } = require('./resolvers');
const { createPool } = require('./db');
const { userFromToken } = require('./auth');

/**
 * Builds (but does not start listening) an Express + Apollo Server (HTTP) +
 * graphql-ws (WebSocket, same /graphql path) server sharing one executable
 * schema and one pg Pool. Returns handles the caller can use to start/stop
 * the server -- this indirection lets tests boot a real HTTP+WS server on an
 * ephemeral port instead of mocking anything.
 */
async function buildServer({ databaseUrl, jwtSecret }) {
  const pool = createPool(databaseUrl);
  const schema = makeExecutableSchema({ typeDefs, resolvers });

  const app = express();
  const httpServer = http.createServer(app);

  const wsServer = new WebSocketServer({ server: httpServer, path: '/graphql' });

  const serverCleanup = useServer(
    {
      schema,
      context: async (ctx) => {
        const params = ctx.connectionParams || {};
        const token = params.authorization || params.Authorization;
        const user = userFromToken(token, jwtSecret);
        return { pool, jwtSecret, user };
      },
    },
    wsServer
  );

  const apolloServer = new ApolloServer({
    schema,
    plugins: [
      ApolloServerPluginDrainHttpServer({ httpServer }),
      {
        async serverWillStart() {
          return {
            async drainServer() {
              await serverCleanup.dispose();
            },
          };
        },
      },
    ],
  });

  await apolloServer.start();

  app.use(
    '/graphql',
    cors(),
    bodyParser.json(),
    expressMiddleware(apolloServer, {
      context: async ({ req }) => {
        const token = req.headers.authorization;
        const user = userFromToken(token, jwtSecret);
        return { pool, jwtSecret, user };
      },
    })
  );

  async function close() {
    // apolloServer.stop() runs our drainServer plugin above, which calls
    // serverCleanup.dispose() -- that's what closes wsServer and all of its
    // live client connections. Closing wsServer ourselves first would leave
    // it already-closed by the time dispose() runs, which throws.
    await apolloServer.stop();
    await new Promise((resolve) => httpServer.close(resolve));
    await pool.end();
  }

  return { app, httpServer, pool, apolloServer, wsServer, close };
}

module.exports = { buildServer };
