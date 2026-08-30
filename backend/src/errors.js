const { GraphQLError } = require('graphql');

class ConflictError extends GraphQLError {
  constructor(message) {
    super(message, { extensions: { code: 'CONFLICT' } });
  }
}

class AuthenticationError extends GraphQLError {
  constructor(message = 'Not authenticated') {
    super(message, { extensions: { code: 'UNAUTHENTICATED' } });
  }
}

class NotFoundError extends GraphQLError {
  constructor(message = 'Not found') {
    super(message, { extensions: { code: 'NOT_FOUND' } });
  }
}

module.exports = { ConflictError, AuthenticationError, NotFoundError };
