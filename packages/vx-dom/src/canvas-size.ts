/** Painting takes ownership of a canvas's bitmap and CSS dimensions. Even
 * assigning its current width again clears it. Keep this with the DOM node
 * so a keyed move preserves the image and removal releases it. */
export const paintedSize = new WeakMap<
  Element,
  { width: number; height: number }
>();
