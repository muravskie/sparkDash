/** Let the browser handle input and telemetry at least this often during a token burst. */
export const STREAM_YIELD_MS = 50;

/**
 * Append the unseen suffix of a growing stream onto one text node.
 * `painted` is how many characters of `next` are already in that node.
 * A replaced node is written once; later calls only append the new slice.
 */
export function appendText(el: Element, painted: number, next: string): number {
  let node = el.firstChild;
  if (node?.nodeType !== Node.TEXT_NODE || el.childNodes.length !== 1) {
    node = document.createTextNode("");
    el.replaceChildren(node);
    painted = 0;
  }
  const text = node as Text;
  if (text.length !== painted || next.length < painted) {
    text.data = next;
    return next.length;
  }
  if (next.length > painted) text.appendData(next.slice(painted));
  return next.length;
}
