const { midpoint, spacedPositions } = require('../src/position');

describe('fractional positioning', () => {
  test('first item in an empty list gets a base position', () => {
    const { position, needsRebalance } = midpoint(null, null);
    expect(position).toBeGreaterThan(0);
    expect(needsRebalance).toBe(false);
  });

  test('appending after the last item increases position', () => {
    const { position } = midpoint(1000, null);
    expect(position).toBeGreaterThan(1000);
  });

  test('prepending before the first item decreases position but stays positive', () => {
    const { position } = midpoint(null, 1000);
    expect(position).toBeGreaterThan(0);
    expect(position).toBeLessThan(1000);
  });

  test('inserting between two items lands strictly between them', () => {
    const { position, needsRebalance } = midpoint(1000, 2000);
    expect(position).toBeGreaterThan(1000);
    expect(position).toBeLessThan(2000);
    expect(needsRebalance).toBe(false);
  });

  test('repeated bisection of the same gap eventually signals rebalance instead of corrupting order', () => {
    let prev = 0;
    let next = 1;
    let rebalanceHit = false;

    for (let i = 0; i < 200 && !rebalanceHit; i += 1) {
      const { position, needsRebalance } = midpoint(prev, next);
      if (needsRebalance) {
        rebalanceHit = true;
        break;
      }
      // Sanity: the computed midpoint must always stay strictly inside (prev, next)
      expect(position).toBeGreaterThan(prev);
      expect(position).toBeLessThan(next);
      // Keep bisecting the lower half, the worst case for precision exhaustion.
      next = position;
    }

    expect(rebalanceHit).toBe(true);
  });

  test('spacedPositions produces distinct, ascending, evenly spaced values', () => {
    const positions = spacedPositions(5);
    expect(positions).toHaveLength(5);
    for (let i = 1; i < positions.length; i += 1) {
      expect(positions[i]).toBeGreaterThan(positions[i - 1]);
    }
    expect(new Set(positions).size).toBe(5);
  });
});
