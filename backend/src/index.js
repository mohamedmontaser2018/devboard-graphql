require('dotenv').config();
const { buildServer } = require('./server');

async function main() {
  const port = process.env.PORT || 4000;
  const { httpServer } = await buildServer({
    databaseUrl: process.env.DATABASE_URL,
    jwtSecret: process.env.JWT_SECRET,
  });

  httpServer.listen(port, () => {
    console.log(`DevBoard GraphQL server ready at http://localhost:${port}/graphql`);
    console.log(`DevBoard GraphQL subscriptions ready at ws://localhost:${port}/graphql`);
  });
}

main().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
