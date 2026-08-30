const { startTestServer, resetDb, gql, registerAndLogin } = require('./helpers');

let server;

beforeAll(async () => {
  server = await startTestServer();
});

afterAll(async () => {
  await server.close();
});

beforeEach(async () => {
  await resetDb(server.pool);
});

describe('auth', () => {
  test('register creates a user and returns a usable token', async () => {
    const { token, user } = await registerAndLogin(server.url, 'alice@example.com', 'Alice');
    expect(token).toEqual(expect.any(String));
    expect(user.email).toBe('alice@example.com');

    const me = await gql(server.url, { query: '{ me { email name } }', token });
    expect(me.data.me.email).toBe('alice@example.com');
  });

  test('registering the same email twice is rejected with CONFLICT', async () => {
    await registerAndLogin(server.url, 'bob@example.com', 'Bob');
    const res = await gql(server.url, {
      query: `mutation { register(email: "bob@example.com", password: "x", name: "Bob2") { token } }`,
    });
    expect(res.errors).toBeTruthy();
    expect(res.errors[0].extensions.code).toBe('CONFLICT');
  });

  test('login with wrong password is rejected', async () => {
    await registerAndLogin(server.url, 'carol@example.com', 'Carol', 'correct-password');
    const res = await gql(server.url, {
      query: `mutation { login(email: "carol@example.com", password: "wrong") { token } }`,
    });
    expect(res.errors).toBeTruthy();
    expect(res.errors[0].extensions.code).toBe('UNAUTHENTICATED');
  });

  test('unauthenticated requests to protected fields are rejected', async () => {
    const res = await gql(server.url, { query: '{ boards { id } }' });
    expect(res.errors).toBeTruthy();
    expect(res.errors[0].extensions.code).toBe('UNAUTHENTICATED');
  });
});

describe('board / column / card CRUD', () => {
  let token;

  beforeEach(async () => {
    ({ token } = await registerAndLogin(server.url, 'owner@example.com', 'Owner'));
  });

  test('creates a board, columns, and cards, and reads them back nested', async () => {
    const boardRes = await gql(server.url, {
      query: `mutation { createBoard(name: "Sprint 1") { id name owner { email } } }`,
      token,
    });
    expect(boardRes.errors).toBeUndefined();
    const boardId = boardRes.data.createBoard.id;
    expect(boardRes.data.createBoard.owner.email).toBe('owner@example.com');

    const col1 = await gql(server.url, {
      query: `mutation($boardId: ID!) { createColumn(boardId: $boardId, name: "To Do") { id name position } }`,
      variables: { boardId },
      token,
    });
    const col2 = await gql(server.url, {
      query: `mutation($boardId: ID!) { createColumn(boardId: $boardId, name: "Done") { id name position } }`,
      variables: { boardId },
      token,
    });
    expect(col2.data.createColumn.position).toBeGreaterThan(col1.data.createColumn.position);

    const columnId = col1.data.createColumn.id;
    const card1 = await gql(server.url, {
      query: `mutation($columnId: ID!) { createCard(columnId: $columnId, title: "Write tests") { id title position } }`,
      variables: { columnId },
      token,
    });
    const card2 = await gql(server.url, {
      query: `mutation($columnId: ID!) { createCard(columnId: $columnId, title: "Ship it", description: "to prod") { id title position description } }`,
      variables: { columnId },
      token,
    });
    expect(card2.data.createCard.position).toBeGreaterThan(card1.data.createCard.position);
    expect(card2.data.createCard.description).toBe('to prod');

    const boardQuery = await gql(server.url, {
      query: `query($id: ID!) {
        board(id: $id) {
          name
          columns { name cards { title } }
        }
      }`,
      variables: { id: boardId },
      token,
    });
    expect(boardQuery.data.board.name).toBe('Sprint 1');
    expect(boardQuery.data.board.columns).toHaveLength(2);
    expect(boardQuery.data.board.columns[0].cards.map((c) => c.title)).toEqual([
      'Write tests',
      'Ship it',
    ]);
  });

  test('boards query only returns boards owned by the caller', async () => {
    await gql(server.url, { query: `mutation { createBoard(name: "Mine") { id } }`, token });
    const { token: otherToken } = await registerAndLogin(server.url, 'other@example.com', 'Other');
    await gql(server.url, { query: `mutation { createBoard(name: "Theirs") { id } }`, token: otherToken });

    const mine = await gql(server.url, { query: '{ boards { name } }', token });
    expect(mine.data.boards.map((b) => b.name)).toEqual(['Mine']);
  });

  test('deleteCard removes the card', async () => {
    const board = await gql(server.url, {
      query: `mutation { createBoard(name: "B") { id } }`,
      token,
    });
    const column = await gql(server.url, {
      query: `mutation($boardId: ID!) { createColumn(boardId: $boardId, name: "C") { id } }`,
      variables: { boardId: board.data.createBoard.id },
      token,
    });
    const card = await gql(server.url, {
      query: `mutation($columnId: ID!) { createCard(columnId: $columnId, title: "Delete me") { id } }`,
      variables: { columnId: column.data.createColumn.id },
      token,
    });

    const del = await gql(server.url, {
      query: `mutation($id: ID!) { deleteCard(cardId: $id) }`,
      variables: { id: card.data.createCard.id },
      token,
    });
    expect(del.data.deleteCard).toBe(true);

    const boardAfter = await gql(server.url, {
      query: `query($id: ID!) { board(id: $id) { columns { cards { id } } } }`,
      variables: { id: board.data.createBoard.id },
      token,
    });
    expect(boardAfter.data.board.columns[0].cards).toHaveLength(0);
  });
});
