# DevBoard

A real-time collaborative Kanban board. Node.js + Apollo Server (GraphQL) with GraphQL subscriptions over WebSocket, real PostgreSQL persistence, and a React + Apollo Client frontend.

## The interesting part: conflict-safe concurrent card reordering

Every Trello-style board has the same nasty concurrency problem hiding under the hood: two people drag cards at the same moment, both aiming for the same gap between two neighbors. Get this wrong and you corrupt the ordering — two cards end up "at the same spot," or the list silently reshuffles into something nobody dragged.

DevBoard's `moveCard` mutation is built around two design decisions that make this correct, not just "usually fine":

### 1. Fractional positioning, not integer indices

Cards store a `DOUBLE PRECISION position` per column. To insert a card between two neighbors, the server takes the floating-point midpoint of their positions. Because there are infinitely many reals between any two distinct reals, a client can always insert something between any two existing cards without ever renumbering the rest of the column — unlike integer indices (`0, 1, 2, ...`), which require shifting every subsequent row's index on every single insert (an O(n) write amplified across every connected client on every drag).

**The degenerate case, handled explicitly:** repeatedly inserting at the exact same spot (e.g., "always drop just after card A") halves the remaining gap each time. IEEE-754 doubles carry ~15-17 significant decimal digits, so after enough successive bisections of the same gap, the computed midpoint becomes indistinguishable from one of its neighbors in floating point (`mid === prev` or `mid === next`). `backend/src/position.js`'s `midpoint()` detects exactly this (`needsRebalance: true`) instead of silently producing a colliding or out-of-order value. When it fires, `moveCard` re-spaces every card in the column to evenly-spaced integers (`1000, 2000, 3000, ...`) *inside the same locked transaction*, then recomputes the midpoint against the fresh values. `backend/tests/position.test.js` proves this by bisecting the same gap ~dozens of times in a loop and asserting the rebalance signal fires before the midpoint ever collides with a neighbor — the degenerate case is not just theoretically handled, it's exercised.

This is the same idea production tools use (Trello's/Jira's LexoRank does base-62 string bisection instead of float bisection, for unbounded precision) — DevBoard uses floats with eager rebalancing because it's simpler to reason about and the rebalance cost is O(column size), paid only on the rare occasion precision is actually exhausted.

### 2. Atomic, conflict-detected writes via `SELECT ... FOR UPDATE` (pessimistic locking)

When a client calls `moveCard(cardId, columnId, prevCardId, nextCardId)`, it's asserting "as far as I know, `prevCardId` and `nextCardId` are still adjacent in `columnId`; put my card between them." That assumption can go stale the instant another client's move lands first.

DevBoard resolves this with an explicit transaction, not an optimistic unique-constraint-and-retry loop:

```sql
BEGIN;
SELECT id, board_id FROM columns WHERE id = $1 FOR UPDATE;  -- (1)
SELECT id, position FROM cards WHERE column_id = $1 AND id != $2 ORDER BY position ASC;  -- (2)
-- verify prevCardId/nextCardId are still adjacent in that list, else ROLLBACK + typed CONFLICT  -- (3)
UPDATE cards SET column_id = $1, position = $2 WHERE id = $3;
COMMIT;
```

1. **Lock the destination column row** with `FOR UPDATE`. Any other transaction trying to move a card into (or create a card in) the same column blocks here until this transaction commits or rolls back. This fully serializes all writers targeting one column — there is no window where two transactions can both believe they're inserting into the same gap.
2. **Re-read the column's cards after acquiring the lock**, so the check sees the true, up-to-the-commit-before-this-one state — including whatever a just-committed concurrent transaction inserted.
3. **Verify adjacency.** If `prevCardId`/`nextCardId` are no longer next to each other in that fresh read (or no longer exist in the column at all), reject with a typed `ConflictError` (`extensions.code: "CONFLICT"`) and roll back. The losing client gets a clear, structured "the board changed, please retry" response — never a corrupted write, never two cards silently sharing a position.

Why pessimistic locking over the alternative (a DB-level `UNIQUE (columnId, position)` constraint plus a retry-on-conflict-error loop)? Both are correct here, but the lock makes the *rejection* semantics precise and cheap: the loser never attempts a write that the database has to reject after the fact, and the winner/loser determination happens deterministically off of "who acquired the row lock first," not off of racing a database constraint violation and then having to disambiguate that error from any other integrity error. The `cards_column_position_uniq UNIQUE (column_id, position) DEFERRABLE INITIALLY DEFERRED` constraint is still present in the schema (see `backend/migrations/001_init.sql`) as a belt-and-suspenders invariant — it's `DEFERRABLE INITIALLY DEFERRED` specifically so the rebalance routine (which briefly re-spaces every card in a column, one `UPDATE` at a time, inside the same transaction) never trips it mid-transaction, only at `COMMIT`.

`backend/tests/conflict.test.js` has the key test: two `moveCard` requests fired concurrently (`Promise.all`) at the *same* `(prevCardId, nextCardId)` gap in the same column. It asserts exactly one succeeds, the other receives `extensions.code === "CONFLICT"`, and the final board state has both cards in a valid, non-colliding, correctly-ordered position — not corrupted, not duplicated.

### 3. Real-time propagation

Every successful mutation (`moveCard`, `createCard`, `createColumn`, `deleteCard`) publishes a typed event (`CARD_MOVED`, `CARD_CREATED`, `COLUMN_CREATED`, `CARD_DELETED`) through an in-memory `graphql-subscriptions` `PubSub`, filtered per-board with `withFilter`. Clients subscribe over a `graphql-ws` WebSocket connection (same `/graphql` path, upgraded), so every browser tab open on a board — not just the one that made the move — sees the change arrive live. `backend/tests/subscription.test.js` opens a *real* WebSocket subscription (via the `ws` package speaking the graphql-ws protocol against the server's actual `WebSocketServer`), triggers the mutation from a **separate** plain-HTTP GraphQL client, and asserts the subscriber receives the correctly-shaped event — nothing here is a mocked pubsub call.

## Architecture

```
backend/
  src/
    schema.js       GraphQL SDL (types, queries, mutations, subscriptions)
    resolvers.js     all resolver logic, including moveCard (the centerpiece)
    position.js      fractional positioning + rebalance logic (pure, unit-tested)
    server.js        Express + Apollo Server (HTTP) + graphql-ws (WebSocket), one schema
    db.js            pg Pool + withTransaction helper
    auth.js           JWT sign/verify, bcrypt hashing
    pubsub.js         graphql-subscriptions PubSub + event name constants
    errors.js         typed GraphQLError subclasses (CONFLICT / UNAUTHENTICATED / NOT_FOUND)
  migrations/001_init.sql   schema: users, boards, columns, cards
  tests/
    position.test.js      unit tests for the fractional-positioning + rebalance logic
    crud.test.js           auth + board/column/card CRUD against real Postgres
    conflict.test.js       the concurrency centerpiece (see above)
    subscription.test.js   real WebSocket subscription end-to-end
frontend/
  src/
    apolloClient.js   HTTP link (queries/mutations) + WS link (subscriptions), split by operation
    AuthContext.jsx   JWT stored in localStorage, hydrated on load
    pages/            Login/Register, Boards list, Board view (columns, cards, move controls)
```

**Auth:** JWT (`jsonwebtoken`), password hashing via `bcryptjs`. Token is sent as an `Authorization: Bearer <token>` header for HTTP, and via `connectionParams` for the WebSocket connection.

**Frontend interaction model:** rather than full HTML5 drag-and-drop (which adds a lot of surface area for comparatively little correctness value), the board view exposes explicit move controls — up/down within a column, and "move to \<other column\>" buttons — each of which computes `prevCardId`/`nextCardId` from the currently-rendered card order and calls the same `moveCard` mutation a drag handler would. The underlying conflict-safe system is identical either way; this was a deliberate scope trade favoring backend correctness and its tests over frontend drag polish.

## Running it

### 1. Database (PostgreSQL, via WSL2 Ubuntu)

```bash
wsl -e bash -c "sudo -u postgres psql -c \"CREATE ROLE devboard LOGIN PASSWORD 'devboard_pw';\""
wsl -e bash -c "sudo -u postgres psql -c \"CREATE DATABASE devboard OWNER devboard;\""
wsl -e bash -c "sudo -u postgres psql -c \"CREATE DATABASE devboard_test OWNER devboard;\""
```

### 2. Backend

```bash
cd backend
cp .env.example .env   # adjust if your DB credentials differ
npm install
npm run migrate         # applies migrations/*.sql to devboard
npm run migrate:test    # applies migrations/*.sql to devboard_test
npm test                 # runs the full suite against devboard_test
npm start                 # boots the server on :4000 (HTTP + WS on /graphql)
```

### 3. Frontend

```bash
cd frontend
npm install
npm run dev      # http://localhost:5173, talks to backend on :4000
npm run build    # production build
```

## Test results (last real run)

```
Test Suites: 4 passed, 4 total
Tests:       19 passed, 19 total
  position.test.js      - fractional positioning + rebalance (unit)
  crud.test.js           - auth, board/column/card CRUD (real Postgres)
  conflict.test.js       - single move, stale-neighbor rejection, THE KEY concurrent-move test,
                            missing-neighbor rejection
  subscription.test.js  - real WebSocket subscription receives cardMoved from a separate client;
                            board-scoped filtering (no cross-board leakage)
```

## What was simplified from a "full" production system

- **No per-board membership/roles.** Any authenticated user can view any board by ID (there's no invite flow). `boards` (the list query) is scoped to boards the caller owns; `board(id)` is not. A real product would add a `board_members` table and enforce it on every field resolver.
- **Frontend uses button-based move controls, not HTML5/pointer drag-and-drop.** The mutation and its correctness guarantees are unaffected — only the input mechanism is simplified.
- **Subscription-driven cache updates use `refetch()` rather than hand-written Apollo cache surgery.** The WebSocket push is real and drives the UI update immediately; the update mechanism (refetch on event) is simpler than incrementally patching the normalized cache for every event shape, at the cost of one extra round-trip per event.
- **Single-process in-memory PubSub.** Fine for one server instance (and for tests); horizontally scaling to multiple backend instances would need a shared pubsub (e.g. Redis) — a drop-in swap since resolvers only depend on the `publish`/`asyncIterator` interface.
