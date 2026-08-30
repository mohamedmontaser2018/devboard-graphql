const { createClient } = require('graphql-ws');
const WebSocket = require('ws');
const { startTestServer, resetDb, gql, registerAndLogin } = require('./helpers');

let server;
let token;

beforeAll(async () => {
  server = await startTestServer();
});

afterAll(async () => {
  await server.close();
});

beforeEach(async () => {
  await resetDb(server.pool);
  ({ token } = await registerAndLogin(server.url, 'sub@example.com', 'Sub User'));
});

const CREATE_BOARD = `mutation($name: String!) { createBoard(name: $name) { id } }`;
const CREATE_COLUMN = `mutation($boardId: ID!, $name: String!) { createColumn(boardId: $boardId, name: $name) { id } }`;
const CREATE_CARD = `mutation($columnId: ID!, $title: String!) { createCard(columnId: $columnId, title: $title) { id title position } }`;
const MOVE_CARD = `mutation($cardId: ID!, $columnId: ID!, $prevCardId: ID, $nextCardId: ID) {
  moveCard(cardId: $cardId, columnId: $columnId, prevCardId: $prevCardId, nextCardId: $nextCardId) {
    id title
  }
}`;

async function setupBoard() {
  const board = (await gql(server.url, { query: CREATE_BOARD, variables: { name: 'Live' }, token })).data
    .createBoard;
  const working = (
    await gql(server.url, { query: CREATE_COLUMN, variables: { boardId: board.id, name: 'Working' }, token })
  ).data.createColumn;
  const backlog = (
    await gql(server.url, { query: CREATE_COLUMN, variables: { boardId: board.id, name: 'Backlog' }, token })
  ).data.createColumn;
  const cardA = (await gql(server.url, { query: CREATE_CARD, variables: { columnId: working.id, title: 'A' }, token }))
    .data.createCard;
  const cardB = (await gql(server.url, { query: CREATE_CARD, variables: { columnId: working.id, title: 'B' }, token }))
    .data.createCard;
  const cardX = (await gql(server.url, { query: CREATE_CARD, variables: { columnId: backlog.id, title: 'X' }, token }))
    .data.createCard;
  return { board, working, backlog, cardA, cardB, cardX };
}

/**
 * These tests open a REAL WebSocket connection (via the `ws` package) and
 * speak the graphql-ws protocol against the server's actual WebSocketServer
 * (see src/server.js). No pubsub call is invoked directly and nothing is
 * mocked -- the mutation is fired over a completely separate plain-HTTP
 * "client" (a second GraphQL connection, distinct from the WS subscriber),
 * exactly mirroring two independent browser tabs.
 */
describe('GraphQL subscriptions (real WebSocket)', () => {
  test('a subscribing client receives cardMoved live when a different client performs the move', async () => {
    const { board, working, backlog, cardA, cardB, cardX } = await setupBoard();

    const wsClient = createClient({
      url: server.wsUrl,
      webSocketImpl: WebSocket,
      connectionParams: { authorization: `Bearer ${token}` },
      retryAttempts: 0,
    });

    const firstEvent = new Promise((resolve, reject) => {
      wsClient.subscribe(
        {
          query: `subscription($boardId: ID!) {
            cardMoved(boardId: $boardId) {
              card { id title }
              fromColumnId
              toColumnId
            }
          }`,
          variables: { boardId: board.id },
        },
        {
          next: (msg) => resolve(msg),
          error: (err) => reject(err),
          complete: () => {},
        }
      );
    });

    // Let the WS subscription actually register server-side before the
    // triggering mutation is sent, so we don't race the subscribe call.
    await new Promise((resolve) => setTimeout(resolve, 300));

    // A *separate* HTTP client performs the move -- the subscriber above
    // never calls moveCard itself.
    const moveRes = await gql(server.url, {
      query: MOVE_CARD,
      variables: { cardId: cardX.id, columnId: working.id, prevCardId: cardA.id, nextCardId: cardB.id },
      token,
    });
    expect(moveRes.errors).toBeUndefined();

    const msg = await Promise.race([
      firstEvent,
      new Promise((_resolve, reject) =>
        setTimeout(() => reject(new Error('Timed out waiting for cardMoved subscription event')), 5000)
      ),
    ]);

    expect(msg.errors).toBeUndefined();
    expect(msg.data.cardMoved.card.id).toBe(cardX.id);
    expect(msg.data.cardMoved.card.title).toBe('X');
    expect(msg.data.cardMoved.fromColumnId).toBe(backlog.id);
    expect(msg.data.cardMoved.toColumnId).toBe(working.id);

    await wsClient.dispose();
  }, 15000);

  test('a subscriber on a different board does not receive events from this board', async () => {
    const { board, working, cardA, cardB, cardX } = await setupBoard();

    const otherBoardRes = await gql(server.url, {
      query: CREATE_BOARD,
      variables: { name: 'Unrelated' },
      token,
    });
    const otherBoardId = otherBoardRes.data.createBoard.id;

    const wsClient = createClient({
      url: server.wsUrl,
      webSocketImpl: WebSocket,
      connectionParams: { authorization: `Bearer ${token}` },
      retryAttempts: 0,
    });

    let receivedOnWrongBoard = false;
    wsClient.subscribe(
      {
        query: `subscription($boardId: ID!) { cardMoved(boardId: $boardId) { card { id } } }`,
        variables: { boardId: otherBoardId },
      },
      {
        next: () => {
          receivedOnWrongBoard = true;
        },
        error: () => {},
        complete: () => {},
      }
    );

    await new Promise((resolve) => setTimeout(resolve, 300));

    const moveRes = await gql(server.url, {
      query: MOVE_CARD,
      variables: { cardId: cardX.id, columnId: working.id, prevCardId: cardA.id, nextCardId: cardB.id },
      token,
    });
    expect(moveRes.errors).toBeUndefined();

    // Give any (incorrect) event delivery a chance to arrive before asserting it didn't.
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(receivedOnWrongBoard).toBe(false);

    await wsClient.dispose();
  }, 15000);
});
