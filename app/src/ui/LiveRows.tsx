import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Animated } from "react-native";
import { Appear, useDrawn } from "./Appear";
import { move, stands } from "./motion";
import { useHeir } from "./platform";

type Item<Row> = { row: Row; gone: boolean };

/** What is gone stays behind the row that it followed until it has left. */
function merge<Row extends { key: string }>(old: Item<Row>[], rows: Row[]) {
  const items = rows.map((row): Item<Row> => ({ row, gone: false }));
  const place = (key: string) => items.findIndex((i) => i.row.key === key);
  for (const [i, { row }] of old.entries())
    if (place(row.key) < 0)
      items.splice(i ? place(old[i - 1].row.key) + 1 : 0, 0, {
        row,
        gone: true,
      });
  return items;
}

/**
 * Rows that fade in when they join the others and out when they are gone. The
 * first ones are simply there. `children` draws one, `empty` is there once
 * none is left. In a browser the focus of a row that leaves goes to the next.
 */
export function LiveRows<Row extends { key: string }>(props: {
  rows: Row[];
  empty?: ReactNode;
  children: (row: Row, index: number) => ReactNode;
}) {
  const { rows, empty, children } = props;
  const drawn = useDrawn();
  const [last, setLast] = useState({ rows, items: merge([], rows) });
  let { items } = last;
  if (last.rows !== rows) {
    items = merge(drawn ? items : [], rows);
    setLast({ rows, items });
  }
  const remove = useCallback(
    (key: string) =>
      setLast(({ rows, items }) => ({
        rows,
        items: items.filter((i) => !i.gone || i.row.key !== key),
      })),
    [],
  );
  if (!items.length && empty)
    return (
      <Appear still={!drawn} style={{ flexGrow: 1 }}>
        {empty}
      </Appear>
    );
  return items.map(({ row, gone }, i) => (
    <LiveRow
      key={row.key}
      id={row.key}
      gone={gone}
      still={!drawn}
      onGone={remove}
    >
      {children(row, i)}
    </LiveRow>
  ));
}

function LiveRow(props: {
  id: string;
  gone: boolean;
  still: boolean;
  onGone: (id: string) => void;
  children: ReactNode;
}) {
  const { id, gone, onGone } = props;
  const [begins] = useState(() => (props.still || stands() ? 1 : 0));
  const at = useRef(new Animated.Value(begins)).current;
  useEffect(() => {
    move(at, gone ? 0 : 1, "appear", () => {
      if (gone) onGone(id);
    });
  }, [at, gone, id, onGone]);
  return (
    <Animated.View
      {...useHeir(gone)}
      pointerEvents={gone ? "none" : "box-none"}
      aria-hidden={gone}
      style={{
        opacity: at,
        transform: [
          {
            translateY: at.interpolate({
              inputRange: [0, 1],
              outputRange: [6, 0],
            }),
          },
        ],
      }}
    >
      {props.children}
    </Animated.View>
  );
}
