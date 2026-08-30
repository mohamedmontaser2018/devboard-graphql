/* Real end-to-end smoke test against a running server (node src/index.js),
 * using plain HTTP for mutations/queries and a real WebSocket for the
 * subscription. Prints each step's result so it can be eyeballed. */
const fetch = require('node-fetch');
const WebSocket = require('ws');
const { createClient } = require('graphql-ws');

const HTTP_URL = 'http://localhost:4000/graphql';
const WS_URL = 'ws://localhost:4000/graphql';

async function gql(query, variables, token) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(HTTP_URL, { method: 'POST', headers, body: JSON.stringify({ query, variables }) });
  const json = await res.json();
  if (json.errors) {
    console.error('GraphQL error:', JSON.stringify(json.errors, null, 2));
    throw new Error('GraphQL request failed');
  }
  return json.data;
}

async function main() {
  const email = `smoke_${Date.now()}@example.com`;

  console.log('\n1) register');
  const reg = await gql(
    `mutation($email:String!,$password:String!,$name:String!){ register(email:$email,password:$password,name:$name){ token user { id email } } }`,
    { email, password: 'smokepw123', name: 'Smoke Tester' }
  );
  console.log('   registered user:', reg.register.user.email);
  const token = reg.register.token;

  console.log('\n2) login (fresh token)');
  const login = await gql(
    `mutation($email:String!,$password:String!){ login(email:$email,password:$password){ token user { email } } }`,
    { email, password: 'smokepw123' }
  );
  console.log('   login OK, token issued for', login.login.user.email);

  console.log('\n3) createBoard / createColumn / createCard');
  const board = await gql(`mutation($n:String!){ createBoard(name:$n){ id name } }`, { n: 'Smoke Board' }, token);
  const boardId = board.createBoard.id;
  console.log('   board:', board.createBoard);

  const colA = await gql(`mutation($b:ID!,$n:String!){ createColumn(boardId:$b,name:$n){ id name position } }`, { b: boardId, n: 'To Do' }, token);
  const colB = await gql(`mutation($b:ID!,$n:String!){ createColumn(boardId:$b,name:$n){ id name position } }`, { b: boardId, n: 'Done' }, token);
  console.log('   columns:', colA.createColumn, colB.createColumn);

  const cardA = await gql(`mutation($c:ID!,$t:String!){ createCard(columnId:$c,title:$t){ id title position } }`, { c: colA.createColumn.id, t: 'Card A' }, token);
  const cardB = await gql(`mutation($c:ID!,$t:String!){ createCard(columnId:$c,title:$t){ id title position } }`, { c: colA.createColumn.id, t: 'Card B' }, token);
  const cardX = await gql(`mutation($c:ID!,$t:String!){ createCard(columnId:$c,title:$t){ id title position } }`, { c: colB.createColumn.id, t: 'Card X' }, token);
  console.log('   cards:', cardA.createCard, cardB.createCard, cardX.createCard);

  console.log('\n4) open a live subscription for this board (a second "client")');
  const wsClient = createClient({ url: WS_URL, webSocketImpl: WebSocket, connectionParams: { authorization: `Bearer ${token}` }, retryAttempts: 0 });
  const subEventPromise = new Promise((resolve, reject) => {
    wsClient.subscribe(
      { query: `subscription($b:ID!){ cardMoved(boardId:$b){ card { id title } fromColumnId toColumnId } }`, variables: { b: boardId } },
      { next: (msg) => resolve(msg), error: reject, complete: () => {} }
    );
  });
  await new Promise((r) => setTimeout(r, 300));

  console.log('\n5) moveCard: move Card X from "Done" into "To Do" between A and B (a separate HTTP client)');
  const move = await gql(
    `mutation($cardId:ID!,$columnId:ID!,$prev:ID,$next:ID){ moveCard(cardId:$cardId,columnId:$columnId,prevCardId:$prev,nextCardId:$next){ id title position } }`,
    { cardId: cardX.createCard.id, columnId: colA.createColumn.id, prev: cardA.createCard.id, next: cardB.createCard.id },
    token
  );
  console.log('   moveCard result:', move.moveCard);

  console.log('\n6) verify via direct query that the new position is correct (strictly between A and B)');
  const check = await gql(`query($id:ID!){ board(id:$id){ columns { name cards { title position } } } }`, { id: boardId }, token);
  console.log('   board state:', JSON.stringify(check.board.columns, null, 2));
  const todoTitles = check.board.columns.find((c) => c.name === 'To Do').cards.map((c) => c.title);
  const ok = todoTitles[0] === 'Card A' && todoTitles[1] === 'Card X' && todoTitles[2] === 'Card B';
  console.log('   order correct (A, X, B)?', ok);
  if (!ok) throw new Error('Position check failed!');

  console.log('\n7) waiting for the live subscription event triggered by step 5...');
  const subMsg = await Promise.race([
    subEventPromise,
    new Promise((_, rej) => setTimeout(() => rej(new Error('subscription timeout')), 5000)),
  ]);
  console.log('   SUBSCRIPTION EVENT RECEIVED (real WebSocket, real server):');
  console.log('  ', JSON.stringify(subMsg.data, null, 2));

  await wsClient.dispose();
  console.log('\nSMOKE TEST PASSED END TO END.');
}

main().catch((err) => {
  console.error('\nSMOKE TEST FAILED:', err);
  process.exit(1);
});
