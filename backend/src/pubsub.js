const { PubSub } = require('graphql-subscriptions');

// A single process-wide in-memory pubsub. Fine for a single-instance
// deployment (and for tests, which spin up their own server instance).
// Swapping in a Redis-backed PubSub for horizontal scaling would be a
// drop-in replacement -- resolvers only depend on the publish/asyncIterator
// interface, not this implementation.
const pubsub = new PubSub();

const EVENTS = {
  CARD_MOVED: 'CARD_MOVED',
  CARD_CREATED: 'CARD_CREATED',
  CARD_UPDATED: 'CARD_UPDATED',
  CARD_DELETED: 'CARD_DELETED',
  COLUMN_CREATED: 'COLUMN_CREATED',
};

module.exports = { pubsub, EVENTS };
