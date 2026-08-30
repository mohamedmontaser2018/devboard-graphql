/**
 * Fractional positioning for ordered lists (columns within a board, cards
 * within a column).
 *
 * Each row stores a DOUBLE PRECISION `position`. To insert an item between
 * neighbors with positions `prev` and `next`, we take the midpoint. Because
 * there are infinitely many real numbers between any two distinct reals,
 * this lets a client insert an item between any two existing items without
 * ever renumbering the rest of the list -- unlike integer indices, which
 * require shifting every subsequent row on every insert.
 *
 * Degenerate case: repeatedly inserting at the same spot (e.g. always
 * "insert just after A") halves the remaining gap every time. IEEE-754
 * doubles have ~15-17 significant decimal digits, so after ~50 successive
 * midpoint bisections in the same gap, `prev` and the computed midpoint
 * become indistinguishable in floating point and `mid === prev` or
 * `mid === next`. RESULT.needsRebalance signals exactly this so the caller
 * can re-space the whole column (see resolvers.js `moveCard`) before
 * computing the position again. In practice this handful of resolver-level
 * rebalances is the same idea production tools (Trello, Jira/LexoRank) use
 * when a lexicographic key runs out of room -- we just detect and rebalance
 * eagerly rather than periodically.
 */

const GAP = 1000;
const EPSILON = Number.EPSILON * 4;

function midpoint(prev, next) {
  if (prev === null && next === null) {
    return { position: GAP, needsRebalance: false };
  }
  if (prev === null) {
    const position = next / 2;
    return { position, needsRebalance: position === next || position <= 0 };
  }
  if (next === null) {
    return { position: prev + GAP, needsRebalance: false };
  }
  const position = prev + (next - prev) / 2;
  const needsRebalance =
    position <= prev + EPSILON || position >= next - EPSILON || position === prev || position === next;
  return { position, needsRebalance };
}

/** Returns evenly spaced positions (GAP, 2*GAP, 3*GAP, ...) for `count` items,
 * used to rebalance a column/board when floating point precision between two
 * neighbors has been exhausted. */
function spacedPositions(count) {
  const out = [];
  for (let i = 1; i <= count; i += 1) out.push(i * GAP);
  return out;
}

module.exports = { midpoint, spacedPositions, GAP };
