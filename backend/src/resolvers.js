const { withFilter } = require('graphql-subscriptions');
const { v4: uuidv4 } = require('uuid');
const { hashPassword, comparePassword, signToken } = require('./auth');
const { withTransaction } = require('./db');
const { midpoint, spacedPositions } = require('./position');
const { pubsub, EVENTS } = require('./pubsub');
const { ConflictError, AuthenticationError, NotFoundError } = require('./errors');

function requireUser(ctx) {
  if (!ctx.user) throw new AuthenticationError();
  return ctx.user;
}

async function getBoardRow(pool, id) {
  const { rows } = await pool.query('SELECT * FROM boards WHERE id = $1', [id]);
  return rows[0] || null;
}

async function getColumnRow(pool, id) {
  const { rows } = await pool.query('SELECT * FROM columns WHERE id = $1', [id]);
  return rows[0] || null;
}

const resolvers = {
  Query: {
    me: (_parent, _args, ctx) => (ctx.user ? { id: ctx.user.id, email: ctx.user.email, name: ctx.user.name } : null),

    boards: async (_parent, _args, ctx) => {
      const user = requireUser(ctx);
      const { rows } = await ctx.pool.query(
        'SELECT * FROM boards WHERE owner_id = $1 ORDER BY created_at ASC',
        [user.id]
      );
      return rows;
    },

    board: async (_parent, { id }, ctx) => {
      requireUser(ctx);
      return getBoardRow(ctx.pool, id);
    },
  },

  Mutation: {
    register: async (_parent, { email, password, name }, ctx) => {
      const existing = await ctx.pool.query('SELECT id FROM users WHERE email = $1', [email]);
      if (existing.rows.length > 0) {
        throw new ConflictError('An account with that email already exists');
      }
      const passwordHash = await hashPassword(password);
      const { rows } = await ctx.pool.query(
        'INSERT INTO users (id, email, password_hash, name) VALUES ($1, $2, $3, $4) RETURNING *',
        [uuidv4(), email, passwordHash, name]
      );
      const user = rows[0];
      const token = signToken(user, ctx.jwtSecret);
      return { token, user };
    },

    login: async (_parent, { email, password }, ctx) => {
      const { rows } = await ctx.pool.query('SELECT * FROM users WHERE email = $1', [email]);
      const user = rows[0];
      if (!user) throw new AuthenticationError('Invalid email or password');
      const valid = await comparePassword(password, user.password_hash);
      if (!valid) throw new AuthenticationError('Invalid email or password');
      const token = signToken(user, ctx.jwtSecret);
      return { token, user };
    },

    createBoard: async (_parent, { name }, ctx) => {
      const user = requireUser(ctx);
      const { rows } = await ctx.pool.query(
        'INSERT INTO boards (id, name, owner_id) VALUES ($1, $2, $3) RETURNING *',
        [uuidv4(), name, user.id]
      );
      return rows[0];
    },

    createColumn: async (_parent, { boardId, name }, ctx) => {
      requireUser(ctx);
      const column = await withTransaction(ctx.pool, async (client) => {
        await client.query('SELECT id FROM boards WHERE id = $1 FOR UPDATE', [boardId]);
        const { rows: existing } = await client.query(
          'SELECT position FROM columns WHERE board_id = $1 ORDER BY position DESC LIMIT 1',
          [boardId]
        );
        const { position } = midpoint(existing[0] ? existing[0].position : null, null);
        const { rows } = await client.query(
          'INSERT INTO columns (id, board_id, name, position) VALUES ($1, $2, $3, $4) RETURNING *',
          [uuidv4(), boardId, name, position]
        );
        return rows[0];
      });
      pubsub.publish(EVENTS.COLUMN_CREATED, { boardId, columnCreated: column });
      return column;
    },

    createCard: async (_parent, { columnId, title, description }, ctx) => {
      requireUser(ctx);
      const card = await withTransaction(ctx.pool, async (client) => {
        await client.query('SELECT id FROM columns WHERE id = $1 FOR UPDATE', [columnId]);
        const { rows: existing } = await client.query(
          'SELECT position FROM cards WHERE column_id = $1 ORDER BY position DESC LIMIT 1',
          [columnId]
        );
        const { position } = midpoint(existing[0] ? existing[0].position : null, null);
        const { rows } = await client.query(
          'INSERT INTO cards (id, column_id, title, description, position) VALUES ($1, $2, $3, $4, $5) RETURNING *',
          [uuidv4(), columnId, title, description || null, position]
        );
        return rows[0];
      });
      const column = await getColumnRow(ctx.pool, columnId);
      pubsub.publish(EVENTS.CARD_CREATED, { boardId: column.board_id, cardCreated: card });
      return card;
    },

    /**
     * The concurrency-safe centerpiece. See README "Conflict-safe reordering"
     * for the full design rationale. In short:
     *
     *  1. Lock the destination column row with SELECT ... FOR UPDATE. Any other
     *     moveCard (or createCard) transaction targeting the same column blocks
     *     here until this transaction commits or rolls back -- concurrent
     *     writers to one column are fully serialized.
     *  2. Re-read the column's cards *after* acquiring the lock, so we see the
     *     true current state (including anything a just-committed concurrent
     *     transaction inserted).
     *  3. Verify prevCardId/nextCardId (what the client believed were adjacent
     *     when it issued the request) are still adjacent. If not, someone else
     *     already moved a card into that gap -- reject with ConflictError
     *     rather than silently computing a bogus position.
     *  4. Compute a midpoint position; if float precision between the two
     *     neighbors is exhausted, rebalance the whole column to evenly spaced
     *     positions first (still holding the lock) and recompute.
     */
    moveCard: async (_parent, { cardId, columnId, prevCardId, nextCardId }, ctx) => {
      requireUser(ctx);
      if (prevCardId && prevCardId === nextCardId) {
        throw new ConflictError('prevCardId and nextCardId must differ');
      }

      const result = await withTransaction(ctx.pool, async (client) => {
        const { rows: colRows } = await client.query(
          'SELECT id, board_id FROM columns WHERE id = $1 FOR UPDATE',
          [columnId]
        );
        const column = colRows[0];
        if (!column) throw new NotFoundError('Column not found');

        const { rows: movingRows } = await client.query('SELECT * FROM cards WHERE id = $1', [cardId]);
        const movingCard = movingRows[0];
        if (!movingCard) throw new NotFoundError('Card not found');
        const fromColumnId = movingCard.column_id;

        const { rows: siblings } = await client.query(
          'SELECT id, position FROM cards WHERE column_id = $1 AND id != $2 ORDER BY position ASC',
          [columnId, cardId]
        );

        const prevIdx = prevCardId ? siblings.findIndex((c) => c.id === prevCardId) : -1;
        const nextIdx = nextCardId ? siblings.findIndex((c) => c.id === nextCardId) : -1;

        if (prevCardId && prevIdx === -1) {
          throw new ConflictError('Board changed: prevCardId is no longer in this column. Please retry.');
        }
        if (nextCardId && nextIdx === -1) {
          throw new ConflictError('Board changed: nextCardId is no longer in this column. Please retry.');
        }
        if (prevCardId && nextCardId && nextIdx !== prevIdx + 1) {
          throw new ConflictError('Board changed: prevCardId and nextCardId are no longer adjacent. Please retry.');
        }
        if (prevCardId && !nextCardId && prevIdx !== siblings.length - 1) {
          throw new ConflictError('Board changed: prevCardId is no longer the last card. Please retry.');
        }
        if (!prevCardId && nextCardId && nextIdx !== 0) {
          throw new ConflictError('Board changed: nextCardId is no longer the first card. Please retry.');
        }
        if (!prevCardId && !nextCardId && siblings.length !== 0) {
          throw new ConflictError('Board changed: column is no longer empty. Please retry.');
        }

        let prevPos = prevCardId ? siblings[prevIdx].position : null;
        let nextPos = nextCardId ? siblings[nextIdx].position : null;

        let { position, needsRebalance } = midpoint(prevPos, nextPos);

        if (needsRebalance) {
          const spaced = spacedPositions(siblings.length);
          for (let i = 0; i < siblings.length; i += 1) {
            await client.query('UPDATE cards SET position = $1 WHERE id = $2', [spaced[i], siblings[i].id]);
          }
          prevPos = prevCardId ? spaced[prevIdx] : null;
          nextPos = nextCardId ? spaced[nextIdx] : null;
          ({ position } = midpoint(prevPos, nextPos));
        }

        const { rows: updated } = await client.query(
          'UPDATE cards SET column_id = $1, position = $2, updated_at = now() WHERE id = $3 RETURNING *',
          [columnId, position, cardId]
        );

        return { card: updated[0], fromColumnId, toColumnId: columnId, boardId: column.board_id };
      });

      pubsub.publish(EVENTS.CARD_MOVED, {
        boardId: result.boardId,
        cardMoved: { card: result.card, fromColumnId: result.fromColumnId, toColumnId: result.toColumnId },
      });

      return result.card;
    },

    deleteCard: async (_parent, { cardId }, ctx) => {
      requireUser(ctx);
      const { rows } = await ctx.pool.query('SELECT * FROM cards WHERE id = $1', [cardId]);
      const card = rows[0];
      if (!card) return false;
      const column = await getColumnRow(ctx.pool, card.column_id);
      await ctx.pool.query('DELETE FROM cards WHERE id = $1', [cardId]);
      pubsub.publish(EVENTS.CARD_DELETED, { boardId: column.board_id, cardDeleted: cardId });
      return true;
    },
  },

  Subscription: {
    cardMoved: {
      subscribe: withFilter(
        () => pubsub.asyncIterator(EVENTS.CARD_MOVED),
        (payload, variables) => payload.boardId === variables.boardId
      ),
    },
    cardCreated: {
      subscribe: withFilter(
        () => pubsub.asyncIterator(EVENTS.CARD_CREATED),
        (payload, variables) => payload.boardId === variables.boardId
      ),
    },
    columnCreated: {
      subscribe: withFilter(
        () => pubsub.asyncIterator(EVENTS.COLUMN_CREATED),
        (payload, variables) => payload.boardId === variables.boardId
      ),
    },
    cardDeleted: {
      subscribe: withFilter(
        () => pubsub.asyncIterator(EVENTS.CARD_DELETED),
        (payload, variables) => payload.boardId === variables.boardId
      ),
    },
  },

  Board: {
    owner: async (board, _args, ctx) => {
      const { rows } = await ctx.pool.query('SELECT * FROM users WHERE id = $1', [board.owner_id]);
      return rows[0];
    },
    columns: async (board, _args, ctx) => {
      const { rows } = await ctx.pool.query(
        'SELECT * FROM columns WHERE board_id = $1 ORDER BY position ASC',
        [board.id]
      );
      return rows;
    },
    createdAt: (board) => board.created_at.toISOString(),
  },

  Column: {
    board: async (column, _args, ctx) => getBoardRow(ctx.pool, column.board_id),
    cards: async (column, _args, ctx) => {
      const { rows } = await ctx.pool.query(
        'SELECT * FROM cards WHERE column_id = $1 ORDER BY position ASC',
        [column.id]
      );
      return rows;
    },
  },

  Card: {
    column: async (card, _args, ctx) => getColumnRow(ctx.pool, card.column_id),
    createdAt: (card) => card.created_at.toISOString(),
    updatedAt: (card) => card.updated_at.toISOString(),
  },
};

module.exports = { resolvers };
