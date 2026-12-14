/** The two portraits in the space of one, with room for the count even at the toolbar's smallest size. */
export function groupCells(shown: number, size: number, more = 0) {
  const pair = shown > 1;
  // At 40 pt a pair has two 22 pt portraits. Only the rounded corners meet. With a count each yields one point.
  const cell = more > 0 ? Math.round(size * 0.525) : pair ? Math.round(size * 0.55) : size;
  const offset = size - cell;
  return {
    cell,
    at: pair
      ? [
          { left: 0, top: 0 },
          { left: offset, top: offset },
        ]
      : [{ left: 0, top: more > 0 ? Math.round(offset / 2) : 0 }],
    badge: more > 0 ? moreBadge(more, size, offset) : null,
  };
}

/** A dedicated slot above the second portrait. Its label can shrink inside the slot, never grow over a face. */
function moreBadge(more: number, size: number, offset: number) {
  const width = offset - Math.max(1, Math.round(size / 40));
  const height = Math.min(width, Math.round(size * 0.4));
  const label = more > 99 ? "99+" : `+${more}`;
  const font = Math.min(Math.round(size * 0.25), Math.floor(width * (label.length > 2 ? 0.52 : 0.61)));
  return { label, font, width, height, top: Math.floor((width - height) / 2) };
}
