// 0.70.4: maths (KaTeX) and code colouring (highlight.js) are about a quarter of the app's code. SafeMarkdown loads
// this only when a message has maths or a code block, so most openings never parse it (a phone feels that).
import makeRehypeHighlight, { type Options } from 'rehype-highlight';
import rehypeKatex from 'rehype-katex';
import 'katex/dist/katex.min.css';

// 0.80.4: rehype-highlight makes a new highlighter — every language registered and built again — each time a
// message's Markdown is set up, so scrolling through code was slow. One is made per options object and kept.
const highlighters = new WeakMap<Options, ReturnType<typeof makeRehypeHighlight>>();
export function rehypeHighlight(options: Options) {
  let highlight = highlighters.get(options);
  if (!highlight) {
    highlight = makeRehypeHighlight(options);
    highlighters.set(options, highlight);
  }
  return highlight;
}

export { rehypeKatex };
