export const MAX_ROLL_DICE = 10_000;

export class RollLimitError extends Error {
  constructor() { super(`Syntax error: DICE_LIMIT_EXCEEDED (maximum ${MAX_ROLL_DICE} dice per roll).`); }
}

export function checkRollCount(count: number, remaining = MAX_ROLL_DICE): void {
  if (!Number.isFinite(count) || count > remaining) throw new RollLimitError();
}

export function withRollBudget<R>(source: { rollDice(count: number, sides: number): R }) {
  let remaining = MAX_ROLL_DICE;
  return {
    rollDice(count: number, sides: number): R {
      checkRollCount(count, remaining);
      if (!Number.isFinite(sides)) throw new Error('Invalid die size.');
      if (count > 0 && sides > 0) remaining -= Math.ceil(count);
      return source.rollDice(count, sides);
    },
  };
}
