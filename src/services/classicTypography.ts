/* ============================================================================
   HOMURA · 古籍版式文字装饰
   ----------------------------------------------------------------------------
   仅把中文句读包成可着色的内联标记；不改变正文文本与字宽，供分页测量和渲染
   共用，确保朱砂标点不会造成分页偏差。
   ========================================================================== */

const CLASSIC_PUNCTUATION_RE = /([，。、；：？！])/g;
const SKIP_CLASSIC_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'RT', 'RP', 'CODE', 'PRE']);
const CLASSIC_PUNCT_CLASS = 'reader-classic-punct';

function shouldSkipNode(node: Node) {
  const parent = node.parentElement;
  return Boolean(parent && SKIP_CLASSIC_TAGS.has(parent.tagName.toUpperCase()));
}

/** 把正文文本节点中的中文句读包成 span；原始文字保持不变，重复调用幂等。 */
export function decorateClassicPunctuationHtml(html: string): string {
  const source = String(html ?? '');
  if (!source || typeof document === 'undefined') return source;
  const template = document.createElement('template');
  template.innerHTML = source;
  const root = template.content;
  if (!root) return source;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (shouldSkipNode(node)) continue;
    const parent = node.parentElement;
    if (parent?.classList.contains(CLASSIC_PUNCT_CLASS)) continue;
    if (CLASSIC_PUNCTUATION_RE.test(node.data)) nodes.push(node);
    CLASSIC_PUNCTUATION_RE.lastIndex = 0;
  }
  for (const node of nodes) {
    const parts = node.data.split(CLASSIC_PUNCTUATION_RE);
    if (parts.length < 2) continue;
    const owner = node.ownerDocument;
    const fragment = owner.createDocumentFragment();
    for (const part of parts) {
      if (!part) continue;
      if (/^[，。、；：？！]$/.test(part)) {
        const span = owner.createElement('span');
        span.className = CLASSIC_PUNCT_CLASS;
        span.textContent = part;
        fragment.appendChild(span);
      } else {
        fragment.appendChild(owner.createTextNode(part));
      }
    }
    node.replaceWith(fragment);
  }
  return template.innerHTML;
}
