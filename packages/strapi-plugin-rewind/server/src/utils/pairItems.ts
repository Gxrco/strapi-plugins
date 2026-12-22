/** One entry of a list, matched - or not - with one of the older list. */
export interface Pair<T> {
  before: T | null;
  after: T | null;
  /** Kept, but no longer in the same order relative to the others. */
  moved: boolean;
}

/** Past this many combinations, guessing by likeness costs more than it tells. */
const MAX_COMPARISONS = 10_000;

/**
 * Works out which entry of one list became which entry of another.
 *
 * Sections have no lasting id - Strapi gives them new ones - so this goes by
 * content: identical ones first, then the most alike of the same kind. Without
 * it, a section added at the top would read as every section having changed.
 */
export const pairItems = <T>(
  before: T[],
  after: T[],
  kindOf: (item: T) => string,
  textOf: (item: T) => string,
  likeness: (a: T, b: T) => number
): Pair<T>[] => {
  /** For each new entry, the position of the old one it came from. */
  const source: (number | null)[] = after.map(() => null);
  const taken = new Set<number>();
  const [oldTexts, newTexts] = [before.map(textOf), after.map(textOf)];
  const pair = (from: number, to: number) => {
    source[to] = from;
    taken.add(from);
  };

  after.forEach((_, to) => {
    // The same position first, so that two equal sections do not seem to swap.
    const from = [to, ...before.keys()].find(
      (index) => index < before.length && !taken.has(index) && oldTexts[index] === newTexts[to]
    );
    if (from !== undefined) pair(from, to);
  });

  const newLeft = after.map((_, index) => index).filter((index) => source[index] === null);
  const oldLeft = before.map((_, index) => index).filter((index) => !taken.has(index));
  const compare = newLeft.length * oldLeft.length <= MAX_COMPARISONS;
  const candidates = newLeft
    .flatMap((to) =>
      oldLeft
        .filter((from) => kindOf(before[from]) === kindOf(after[to]))
        .map((from) => ({ from, to, score: compare ? likeness(before[from], after[to]) : 0 }))
    )
    .sort(
      (a, b) =>
        b.score - a.score || Math.abs(a.from - a.to) - Math.abs(b.from - b.to) || a.to - b.to
    );
  for (const { from, to } of candidates) {
    if (source[to] === null && !taken.has(from)) pair(from, to);
  }

  const inOrder = longestRun(source.filter((from): from is number => from !== null));
  return [
    ...after.map((item, index) => {
      const from = source[index];
      return {
        before: from === null ? null : before[from],
        after: item,
        moved: from !== null && !inOrder.has(from),
      };
    }),
    ...before
      .filter((_, index) => !taken.has(index))
      .map((item) => ({ before: item, after: null, moved: false })),
  ];
};

/** The most entries that kept their order, so the fewest are called moved. */
const longestRun = (values: number[]): Set<number> => {
  const best: number[][] = [];
  values.forEach((value, index) => {
    let run: number[] = [];
    for (let i = 0; i < index; i += 1) {
      if (values[i] < value && best[i].length > run.length) run = best[i];
    }
    best.push([...run, value]);
  });
  return new Set(best.reduce((longest, run) => (run.length > longest.length ? run : longest), []));
};
