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
  ({ token } = await registerAndLogin(server.url, 'mover@example.com', 'Mover'));
});

const CREATE_BOARD = `mutation($name: String!) { createBoard(name: $name) { id } }`;
const CREATE_COLUMN = `mutation($boardId: ID!, $name: String!) { createColumn(boardId: $boardId, name: $name) { id } }`;
const CREATE_CARD = `mutation($columnId: ID!, $title: String!) { createCard(columnId: $columnId, title: $title) { id title position } }`;
const MOVE_CARD = `mutation($cardId: ID!, $columnId: ID!, $prevCardId: ID, $nextCardId: ID) {
  moveCard(cardId: $cardId, columnId: $columnId, prevCardId: $prevCardId, nextCardId: $nextCardId) {
    id title position
  }
}`;
const BOARD_QUERY = `query($id: ID!) {
  board(id: $id) {
    columns { id name cards { id title position } }
  }
}`;

async function setupBoard() {
  const board = (await gql(server.url, { query: CREATE_BOARD, variables: { name: 'Race' }, token })).data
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
  const cardY = (await gql(server.url, { query: CREATE_CARD, variables: { columnId: backlog.id, title: 'Y' }, token }))
    .data.createCard;

  return { board, working, backlog, cardA, cardB, cardX, cardY };
}

describe('moveCard', () => {
  test('a single move succeeds and persists the correct relative position', async () => {
    const { working, cardA, cardB, cardX } = await setupBoard();

    const res = await gql(server.url, {
      query: MOVE_CARD,
      variables: { cardId: cardX.id, columnId: working.id, prevCardId: cardA.id, nextCardId: cardB.id },
      token,
    });

    expect(res.errors).toBeUndefined();
    const moved = res.data.moveCard;
    expect(moved.position).toBeGreaterThan(cardA.position);
    expect(moved.position).toBeLessThan(cardB.position);
  });

  test('moving with a stale prev/next pair (already occupied) is rejected with CONFLICT', async () => {
    const { working, cardA, cardB, cardX, cardY } = await setupBoard();

    const first = await gql(server.url, {
      query: MOVE_CARD,
      variables: { cardId: cardX.id, columnId: working.id, prevCardId: cardA.id, nextCardId: cardB.id },
      token,
    });
    expect(first.errors).toBeUndefined();

    // Y targets the *same* (A, B) gap, which X has already filled.
    const second = await gql(server.url, {
      query: MOVE_CARD,
      variables: { cardId: cardY.id, columnId: working.id, prevCardId: cardA.id, nextCardId: cardB.id },
      token,
    });
    expect(second.errors).toBeTruthy();
    expect(second.errors[0].extensions.code).toBe('CONFLICT');
  });

  test('THE KEY TEST: two concurrent moves into the same (A, B) gap -- exactly one wins, the other gets a typed CONFLICT, and the final order is valid', async () => {
    const { board, working, cardA, cardB, cardX, cardY } = await setupBoard();

    const [resX, resY] = await Promise.all([
      gql(server.url, {
        query: MOVE_CARD,
        variables: { cardId: cardX.id, columnId: working.id, prevCardId: cardA.id, nextCardId: cardB.id },
        token,
      }),
      gql(server.url, {
        query: MOVE_CARD,
        variables: { cardId: cardY.id, columnId: working.id, prevCardId: cardA.id, nextCardId: cardB.id },
        token,
      }),
    ]);

    const results = [resX, resY];
    const succeeded = results.filter((r) => !r.errors);
    const failed = results.filter((r) => r.errors);

    // Exactly one request succeeds...
    expect(succeeded).toHaveLength(1);
    // ...and the other fails with the typed conflict error, not a generic 500 or silent corruption.
    expect(failed).toHaveLength(1);
    expect(failed[0].errors[0].extensions.code).toBe('CONFLICT');
    expect(failed[0].errors[0].message).toMatch(/board changed/i);

    // Final board state: exactly one of X/Y landed in Working, in a valid,
    // non-colliding, correctly-ordered position between A and B.
    const boardState = await gql(server.url, { query: BOARD_QUERY, variables: { id: board.id }, token });
    const workingCol = boardState.data.board.columns.find((c) => c.id === working.id);
    const backlogCol = boardState.data.board.columns.find((c) => c.name === 'Backlog');

    expect(workingCol.cards).toHaveLength(3);
    const titles = workingCol.cards.map((c) => c.title);
    expect(titles[0]).toBe('A');
    expect(titles[2]).toBe('B');
    expect(['X', 'Y']).toContain(titles[1]);

    // No duplicate / colliding positions, and strictly ascending order.
    const positions = workingCol.cards.map((c) => c.position);
    expect(new Set(positions).size).toBe(positions.length);
    expect(positions[0]).toBeLessThan(positions[1]);
    expect(positions[1]).toBeLessThan(positions[2]);

    // The loser stayed exactly where it was (still in Backlog, untouched).
    expect(backlogCol.cards).toHaveLength(1);
  });

  test('rejects a move whose prevCardId no longer exists in the target column', async () => {
    const { working, cardA, cardB, cardX } = await setupBoard();
    const res = await gql(server.url, {
      query: MOVE_CARD,
      variables: { cardId: cardX.id, columnId: working.id, prevCardId: '00000000-0000-0000-0000-000000000000', nextCardId: cardB.id },
      token,
    });
    expect(res.errors).toBeTruthy();
    expect(res.errors[0].extensions.code).toBe('CONFLICT');
  });
});
