// Where each row of an open conversation is, in points from the first one.
// Rows far from the reader are not mounted. They count with the height they
// had, or with a guess that only the length of the scroll bar depends on.

/** The rows from `first` to before `end`. */
export type Range = { first: number; end: number };

export function places() {
  let rows: { key: string; guess: number }[] = [];
  let index = new Map<string, number>();
  const heights = new Map<string, number>();
  // The top of every row, then the lower edge of the last one.
  let tops: number[] | undefined;

  function edges() {
    if (tops) return tops;
    let y = 0;
    tops = [0];
    for (const { key, guess } of rows)
      tops.push((y += heights.get(key) ?? guess));
    return tops;
  }
  /** The row at `y`. Outside of all rows it is the nearest one. */
  function at(y: number) {
    const tops = edges();
    let low = 0;
    let high = rows.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (tops[middle] <= y) low = middle;
      else high = middle - 1;
    }
    return low;
  }
  return {
    /** Replace the rows. Known heights stay with their key. */
    set(next: typeof rows) {
      rows = next;
      index = new Map(rows.map(({ key }, i) => [key, i]));
      tops = undefined;
    },
    measure(key: string, height: number) {
      // The same height can arrive with another rounding.
      if (Math.abs((heights.get(key) ?? NaN) - height) < 0.1) return;
      heights.set(key, height);
      tops = undefined;
    },
    /** Text of another width has another height. */
    forget() {
      heights.clear();
      tops = undefined;
    },
    at,
    index: (key: string) => index.get(key),
    key: (i: number): string | undefined => rows[i]?.key,
    top: (i: number) => edges()[i],
    height: (i: number) => edges()[i + 1] - edges()[i],
    get total() {
      return edges()[rows.length];
    },
    /** The rows that `from` and `to` enclose or cut. */
    range: (from: number, to: number): Range =>
      rows.length ? { first: at(from), end: at(to) + 1 } : { first: 0, end: 0 },
    /**
     * The row to hold in place while others change: the first that begins in
     * the upper half of the screen, otherwise the one that fills it.
     */
    anchor(y: number, height: number) {
      const row = at(y);
      const next = row + 1;
      return edges()[row] < y &&
        next < rows.length &&
        edges()[next] < y + height / 2
        ? next
        : row;
    },
  };
}
