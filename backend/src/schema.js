const typeDefs = `#graphql
  type User {
    id: ID!
    email: String!
    name: String!
  }

  type AuthPayload {
    token: String!
    user: User!
  }

  type Board {
    id: ID!
    name: String!
    owner: User!
    columns: [Column!]!
    createdAt: String!
  }

  type Column {
    id: ID!
    board: Board!
    name: String!
    position: Float!
    cards: [Card!]!
  }

  type Card {
    id: ID!
    column: Column!
    title: String!
    description: String
    position: Float!
    createdAt: String!
    updatedAt: String!
  }

  type CardMovedPayload {
    card: Card!
    fromColumnId: ID!
    toColumnId: ID!
  }

  type Query {
    me: User
    boards: [Board!]!
    board(id: ID!): Board
  }

  type Mutation {
    register(email: String!, password: String!, name: String!): AuthPayload!
    login(email: String!, password: String!): AuthPayload!

    createBoard(name: String!): Board!
    createColumn(boardId: ID!, name: String!): Column!
    createCard(columnId: ID!, title: String!, description: String): Card!

    """
    Moves a card into (or within) a column, inserting it between prevCardId
    and nextCardId (either may be null to mean "start of column" / "end of
    column"). The server atomically verifies prevCardId and nextCardId are
    still adjacent in the destination column before committing; if another
    move has already inserted something between them, this fails with a
    CONFLICT error and the client should re-fetch the board and retry.
    """
    moveCard(cardId: ID!, columnId: ID!, prevCardId: ID, nextCardId: ID): Card!

    deleteCard(cardId: ID!): Boolean!
  }

  type Subscription {
    cardMoved(boardId: ID!): CardMovedPayload!
    cardCreated(boardId: ID!): Card!
    columnCreated(boardId: ID!): Column!
    cardDeleted(boardId: ID!): ID!
  }
`;

module.exports = { typeDefs };
