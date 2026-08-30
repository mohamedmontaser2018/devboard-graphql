const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const SALT_ROUNDS = 10;

function hashPassword(plain) {
  return bcrypt.hash(plain, SALT_ROUNDS);
}

function comparePassword(plain, hash) {
  return bcrypt.compare(plain, hash);
}

function signToken(user, secret) {
  return jwt.sign({ sub: user.id, email: user.email, name: user.name }, secret, {
    expiresIn: '7d',
  });
}

function verifyToken(token, secret) {
  try {
    return jwt.verify(token, secret);
  } catch (err) {
    return null;
  }
}

/** Extracts a bearer token from an HTTP Authorization header or a
 * graphql-ws connectionParams object, and resolves it to a { id, email, name }
 * user shape (or null if absent/invalid). Does not hit the DB -- the JWT
 * payload carries what we need for authorization checks. */
function userFromToken(token, secret) {
  if (!token) return null;
  const raw = token.startsWith('Bearer ') ? token.slice(7) : token;
  const payload = verifyToken(raw, secret);
  if (!payload) return null;
  return { id: payload.sub, email: payload.email, name: payload.name };
}

module.exports = {
  hashPassword,
  comparePassword,
  signToken,
  verifyToken,
  userFromToken,
};
