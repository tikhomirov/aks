// Deterministic Markdown -> Confluence Server/DC storage XHTML converter.
// No external dependencies and no raw HTML passthrough: every source character
// is escaped unless it is part of a supported Markdown construct.

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isWhitespaceChar(ch) {
  return ch === undefined || /\s/.test(ch);
}

function isAlnumChar(ch) {
  return ch !== undefined && /[\p{L}\p{N}]/u.test(ch);
}

function safeUrl(raw) {
  let url = String(raw ?? '').trim();
  if (!url) return null;
  if (/[\u0000-\u001f\u007f]/.test(url)) return null;
  const compact = url.replace(/\s+/g, '').toLowerCase();
  if (/^(?:javascript|data|vbscript|file|blob):/.test(compact)) return null;
  if (/^[a-z][a-z0-9+.-]*:/.test(compact)) {
    if (!/^(?:https?:|mailto:)/.test(compact)) return null;
    return url;
  }
  return url;
}

function findClosingDelimiter(src, start, delimiter, ch) {
  let from = start;
  while (from < src.length) {
    const pos = src.indexOf(delimiter, from);
    if (pos === -1) return -1;
    let backslashes = 0;
    for (let k = pos - 1; k >= 0 && src[k] === '\\'; k -= 1) backslashes += 1;
    if (backslashes % 2 === 1) {
      from = pos + delimiter.length;
      continue;
    }
    const before = src[pos - 1];
    const after = src[pos + delimiter.length];
    if (pos === start || isWhitespaceChar(before)) {
      from = pos + delimiter.length;
      continue;
    }
    if (ch === '_' && isAlnumChar(after)) {
      from = pos + delimiter.length;
      continue;
    }
    if (ch === '*' && after === '*') {
      from = pos + delimiter.length;
      continue;
    }
    return pos;
  }
  return -1;
}

function stripInlineMarkdown(value) {
  return String(value ?? '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/_([^_]+)_/g, '$1')
    .replace(/\\([\\`*_{}\[\]()#+\-.!|>~<])/g, '$1');
}

function parseLinkAt(src, index, isImage = false) {
  const bracketStart = isImage ? index + 1 : index;
  if (src[bracketStart] !== '[') return null;
  let depth = 1;
  let j = bracketStart + 1;
  while (j < src.length && depth > 0) {
    if (src[j] === '\\') {
      j += 2;
      continue;
    }
    if (src[j] === '`') {
      const closeTick = src.indexOf('`', j + 1);
      if (closeTick !== -1) {
        j = closeTick + 1;
        continue;
      }
    }
    if (src[j] === '[') depth += 1;
    else if (src[j] === ']') {
      depth -= 1;
      if (depth === 0) break;
    }
    j += 1;
  }
  if (depth !== 0 || src[j + 1] !== '(') return null;
  let parenDepth = 1;
  let k = j + 2;
  while (k < src.length && parenDepth > 0) {
    if (src[k] === '\\') {
      k += 2;
      continue;
    }
    if (src[k] === '(') parenDepth += 1;
    else if (src[k] === ')') {
      parenDepth -= 1;
      if (parenDepth === 0) break;
    }
    k += 1;
  }
  if (parenDepth !== 0) return null;
  const label = src.slice(bracketStart + 1, j);
  let destRaw = src.slice(j + 2, k).trim();
  let title = null;
  if (destRaw.startsWith('<')) {
    const closeAngle = destRaw.indexOf('>');
    if (closeAngle === -1) return null;
    const rest = destRaw.slice(closeAngle + 1).trim();
    destRaw = destRaw.slice(1, closeAngle);
    const titleMatch = rest.match(/^["'(](.*)["')]$/);
    if (titleMatch) title = titleMatch[1];
  } else {
    const titleMatch = destRaw.match(/^([^\s]+)\s+["'(](.*)["')]$/);
    if (titleMatch) {
      destRaw = titleMatch[1];
      title = titleMatch[2];
    }
  }
  const href = safeUrl(destRaw);
  let html;
  if (isImage) {
    const alt = stripInlineMarkdown(label) || destRaw;
    html = href ? `<a href="${escapeHtml(href)}">${escapeHtml(alt)}</a>` : escapeHtml(alt);
  } else if (href) {
    const titleAttr = title ? ` title="${escapeHtml(title)}"` : '';
    html = `<a href="${escapeHtml(href)}"${titleAttr}>${renderInline(label)}</a>`;
  } else {
    html = renderInline(label);
  }
  return { html, end: k + 1 };
}

function parseEmphasis(src, index) {
  const ch = src[index];
  let count = 0;
  while (src[index + count] === ch) count += 1;
  const runs = count >= 3 ? [3, 2, 1] : (count === 2 ? [2, 1] : [1]);
  if (ch === '_' && index > 0 && isAlnumChar(src[index - 1])) return null;
  for (const run of runs) {
    const delimiter = ch.repeat(run);
    if (isWhitespaceChar(src[index + run])) continue;
    const close = findClosingDelimiter(src, index + run, delimiter, ch);
    if (close === -1) continue;
    const inner = src.slice(index + run, close);
    if (!inner) continue;
    const rendered = renderInline(inner);
    const html = run === 3
      ? `<strong><em>${rendered}</em></strong>`
      : (run === 2 ? `<strong>${rendered}</strong>` : `<em>${rendered}</em>`);
    return { html, end: close + run };
  }
  return null;
}

function renderInline(text) {
  const src = String(text ?? '');
  let out = '';
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '\n') {
      out += '\n';
      i += 1;
      continue;
    }
    if (ch === '\\' && i + 1 < src.length && /[\\`*_{}\[\]()#+\-.!|>~<]/.test(src[i + 1])) {
      out += escapeHtml(src[i + 1]);
      i += 2;
      continue;
    }
    if (ch === '`') {
      let run = 1;
      while (src[i + run] === '`') run += 1;
      const fence = '`'.repeat(run);
      const close = src.indexOf(fence, i + run);
      if (close !== -1) {
        let code = src.slice(i + run, close).replace(/\n/g, ' ');
        if (code.length >= 2 && code.startsWith(' ') && code.endsWith(' ') && code.trim() !== '') {
          code = code.slice(1, -1);
        }
        out += `<code>${escapeHtml(code)}</code>`;
        i = close + run;
        continue;
      }
      out += escapeHtml(fence);
      i += run;
      continue;
    }
    if (ch === '!' && src[i + 1] === '[') {
      const parsed = parseLinkAt(src, i, true);
      if (parsed) {
        out += parsed.html;
        i = parsed.end;
        continue;
      }
    }
    if (ch === '[') {
      const parsed = parseLinkAt(src, i, false);
      if (parsed) {
        out += parsed.html;
        i = parsed.end;
        continue;
      }
    }
    if (ch === '<') {
      const auto = src.slice(i).match(/^<((?:https?:\/\/|mailto:)[^<>\s]+)>/i);
      if (auto) {
        const href = safeUrl(auto[1]);
        if (href) {
          out += `<a href="${escapeHtml(href)}">${escapeHtml(auto[1])}</a>`;
          i += auto[0].length;
          continue;
        }
      }
      out += '&lt;';
      i += 1;
      continue;
    }
    if (ch === '*' || ch === '_') {
      const parsed = parseEmphasis(src, i);
      if (parsed) {
        out += parsed.html;
        i = parsed.end;
        continue;
      }
      out += escapeHtml(ch);
      i += 1;
      continue;
    }
    out += escapeHtml(ch);
    i += 1;
  }
  return out;
}

function listMatch(line) {
  const match = String(line).match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
  if (!match) return null;
  const indent = match[1].replace(/\t/g, '    ').length;
  return {
    indent,
    ordered: /^\d/.test(match[2]),
    text: match[3],
  };
}

function isHorizontalRule(line) {
  return /^\s{0,3}(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/.test(line);
}

function splitTableRow(line) {
  let text = String(line).trim();
  if (text.startsWith('|')) text = text.slice(1);
  if (text.endsWith('|') && !text.endsWith('\\|')) text = text.slice(0, -1);
  const cells = [];
  let current = '';
  let inCode = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '`') {
      inCode = !inCode;
      current += ch;
      continue;
    }
    if (ch === '\\' && text[i + 1] === '|') {
      current += '|';
      i += 1;
      continue;
    }
    if (ch === '|' && !inCode) {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

function isTableDelimiter(line) {
  if (!String(line).includes('|') || !String(line).includes('-')) return false;
  const cells = splitTableRow(line);
  return cells.length > 0 && cells.every((cell) => /^:?-+:?$/.test(cell.trim()));
}

function isTableStart(lines, index) {
  if (index + 1 >= lines.length) return false;
  if (!String(lines[index]).includes('|')) return false;
  return isTableDelimiter(lines[index + 1]);
}

function isBlockStart(lines, index) {
  const line = lines[index];
  if (line === undefined || !line.trim()) return true;
  if (/^\s{0,3}(`{3,}|~{3,})/.test(line)) return true;
  if (/^\s{0,3}#{1,6}[ \t]+/.test(line)) return true;
  if (isHorizontalRule(line)) return true;
  if (/^\s{0,3}>/.test(line)) return true;
  if (isTableStart(lines, index)) return true;
  if (listMatch(line)) return true;
  return false;
}

function renderListGroup(items, start, indent, ordered) {
  let html = ordered ? '<ol>' : '<ul>';
  let index = start;
  while (index < items.length) {
    const item = items[index];
    if (item.indent < indent) break;
    if (item.indent > indent) break;
    if (item.ordered !== ordered) break;
    index += 1;
    let content = renderInline(item.text);
    if (index < items.length && items[index].indent > indent) {
      const nested = renderListGroup(items, index, items[index].indent, items[index].ordered);
      content += `\n${nested.html}`;
      index = nested.next;
    }
    html += `\n<li>${content}</li>`;
  }
  html += `\n</${ordered ? 'ol' : 'ul'}>`;
  return { html, next: index };
}

function renderList(items) {
  const blocks = [];
  let index = 0;
  while (index < items.length) {
    const result = renderListGroup(items, index, items[index].indent, items[index].ordered);
    blocks.push(result.html);
    if (result.next <= index) break;
    index = result.next;
  }
  return blocks.join('\n');
}

export function markdownToStorage(markdown) {
  const src = String(markdown ?? '').replace(/\r\n?/g, '\n');
  if (!src.trim()) return '';
  const lines = src.split('\n');
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i += 1;
      continue;
    }
    const fence = line.match(/^\s{0,3}(`{3,}|~{3,})\s*([^\s`]*)?\s*$/);
    if (fence) {
      const marker = fence[1][0];
      const length = fence[1].length;
      const code = [];
      i += 1;
      while (i < lines.length) {
        const close = lines[i].match(/^\s{0,3}(`{3,}|~{3,})\s*$/);
        if (close && close[1][0] === marker && close[1].length >= length) {
          i += 1;
          break;
        }
        code.push(lines[i]);
        i += 1;
      }
      out.push(`<pre><code>${escapeHtml(code.join('\n'))}</code></pre>`);
      continue;
    }
    const heading = line.match(/^\s{0,3}(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$/);
    if (heading) {
      const level = heading[1].length;
      out.push(`<h${level}>${renderInline(heading[2].trim())}</h${level}>`);
      i += 1;
      continue;
    }
    if (isHorizontalRule(line)) {
      out.push('<hr/>');
      i += 1;
      continue;
    }
    if (/^\s{0,3}>/.test(line)) {
      const quote = [];
      while (i < lines.length && /^\s{0,3}>/.test(lines[i])) {
        quote.push(lines[i].replace(/^\s{0,3}>\s?/, ''));
        i += 1;
      }
      const inner = markdownToStorage(quote.join('\n')).trim();
      out.push(`<blockquote>${inner}</blockquote>`);
      continue;
    }
    if (isTableStart(lines, i)) {
      const headerCells = splitTableRow(lines[i]);
      const rows = [];
      i += 2;
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        if (isBlockStart(lines, i) && !isTableStart(lines, i)) break;
        rows.push(splitTableRow(lines[i]));
        i += 1;
      }
      const normalizeRow = (cells) => {
        const result = [];
        for (let c = 0; c < headerCells.length; c += 1) result.push(cells[c] ?? '');
        return result;
      };
      let html = `<table><thead><tr>${headerCells.map((cell) => `<th>${renderInline(cell)}</th>`).join('')}</tr></thead><tbody>`;
      for (const row of rows) {
        const cells = normalizeRow(row);
        html += `<tr>${cells.map((cell) => `<td>${renderInline(cell)}</td>`).join('')}</tr>`;
      }
      html += '</tbody></table>';
      out.push(html);
      continue;
    }
    const listItem = listMatch(line);
    if (listItem) {
      const items = [];
      while (i < lines.length) {
        const current = lines[i];
        if (!current.trim()) break;
        const parsed = listMatch(current);
        if (parsed) {
          items.push(parsed);
          i += 1;
          continue;
        }
        if (items.length && /^\s+/.test(current)) {
          items[items.length - 1].text += `\n${current.trim()}`;
          i += 1;
          continue;
        }
        break;
      }
      out.push(renderList(items));
      continue;
    }
    const paragraph = [line];
    i += 1;
    while (i < lines.length && !isBlockStart(lines, i)) {
      paragraph.push(lines[i]);
      i += 1;
    }
    out.push(`<p>${renderInline(paragraph.join('\n').trim())}</p>`);
  }
  return out.join('\n');
}

// ---------------------------------------------------------------------------
// Deterministic storage XHTML -> Markdown converter (T-18).
// Pure string/token parsing: no DOM, no script execution, no raw HTML output.
// Entities are decoded once; anything that still looks like an HTML tag in
// text is backslash-escaped so the resulting Markdown cannot inject raw HTML.

const NAMED_ENTITIES = Object.freeze({
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  mdash: '\u2014',
  ndash: '\u2013',
  hellip: '\u2026',
  laquo: '\u00ab',
  raquo: '\u00bb',
  lsquo: '\u2018',
  rsquo: '\u2019',
  ldquo: '\u201c',
  rdquo: '\u201d',
  copy: '\u00a9',
  reg: '\u00ae',
  trade: '\u2122',
});

const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'source', 'track', 'wbr',
]);

const INLINE_TAGS = new Set([
  'a', 'abbr', 'b', 'bdi', 'bdo', 'br', 'cite', 'code', 'data', 'del', 'dfn',
  'em', 'i', 'img', 'ins', 'kbd', 'mark', 'q', 's', 'samp', 'small', 'span',
  'strike', 'strong', 'sub', 'sup', 'time', 'tt', 'u', 'var', 'wbr',
]);

const BLOCK_TAGS = new Set([
  'address', 'article', 'aside', 'blockquote', 'body', 'dd', 'details',
  'div', 'dl', 'dt', 'fieldset', 'figcaption', 'figure', 'footer', 'form',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'html', 'li', 'main',
  'nav', 'ol', 'p', 'pre', 'section', 'summary', 'table', 'tbody', 'td',
  'tfoot', 'th', 'thead', 'tr', 'ul',
]);

function decodeEntities(text) {
  return String(text ?? '').replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]+);/gi, (match, entity) => {
    if (entity[0] === '#') {
      const hex = entity[1] === 'x' || entity[1] === 'X';
      const code = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfFF)) return match;
      try {
        return String.fromCodePoint(code);
      } catch {
        return match;
      }
    }
    const named = NAMED_ENTITIES[entity.toLowerCase()];
    return named ?? match;
  });
}

function parseAttributes(text) {
  const attrs = {};
  const re = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match;
  while ((match = re.exec(String(text ?? '')))) {
    const name = match[1].toLowerCase();
    const value = match[2] ?? match[3] ?? match[4] ?? '';
    attrs[name] = decodeEntities(value);
  }
  return attrs;
}

function parseStorageHtml(html) {
  const src = String(html ?? '');
  const root = { type: 'root', tag: '#root', attrs: {}, children: [] };
  const stack = [root];
  const appendText = (text) => {
    if (!text) return;
    const decoded = decodeEntities(text);
    if (!decoded) return;
    const parent = stack[stack.length - 1];
    const last = parent.children[parent.children.length - 1];
    if (last && last.type === 'text') last.text += decoded;
    else parent.children.push({ type: 'text', text: decoded });
  };
  let i = 0;
  while (i < src.length) {
    const lt = src.indexOf('<', i);
    if (lt === -1) {
      appendText(src.slice(i));
      break;
    }
    if (lt > i) appendText(src.slice(i, lt));
    if (src.startsWith('<!--', lt)) {
      const end = src.indexOf('-->', lt + 4);
      i = end === -1 ? src.length : end + 3;
      continue;
    }
    if (src.startsWith('<![CDATA[', lt)) {
      const end = src.indexOf(']]>', lt + 9);
      const raw = src.slice(lt + 9, end === -1 ? src.length : end);
      stack[stack.length - 1].children.push({ type: 'text', text: raw });
      i = end === -1 ? src.length : end + 3;
      continue;
    }
    if (src[lt + 1] === '!' || src[lt + 1] === '?') {
      const end = src.indexOf('>', lt + 2);
      i = end === -1 ? src.length : end + 1;
      continue;
    }
    let j = lt + 1;
    let quote = null;
    while (j < src.length) {
      const ch = src[j];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        break;
      }
      j += 1;
    }
    if (j >= src.length) {
      appendText(src.slice(lt));
      break;
    }
    const raw = src.slice(lt + 1, j).trim();
    i = j + 1;
    if (!raw) continue;
    if (raw.startsWith('/')) {
      const nameMatch = raw.match(/^\/\s*([^\s>]+)/);
      if (!nameMatch) continue;
      const name = nameMatch[1].toLowerCase();
      for (let k = stack.length - 1; k >= 1; k -= 1) {
        if (stack[k].tag === name) {
          stack.length = k;
          break;
        }
      }
      continue;
    }
    const selfClosing = /\/\s*$/.test(raw);
    const content = selfClosing ? raw.replace(/\/\s*$/, '').trim() : raw;
    const nameMatch = content.match(/^([^\s/>]+)/);
    if (!nameMatch) continue;
    const tag = nameMatch[1].toLowerCase();
    const attrs = parseAttributes(content.slice(nameMatch[0].length));
    if (tag === 'script' || tag === 'style') {
      const escapedTag = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const closeRe = new RegExp(`</\\s*${escapedTag}\\s*>`, 'i');
      const rest = src.slice(i);
      const match = closeRe.exec(rest);
      i = match ? i + match.index + match[0].length : src.length;
      continue;
    }
    const element = { type: 'element', tag, attrs, children: [] };
    stack[stack.length - 1].children.push(element);
    if (!selfClosing && !VOID_TAGS.has(tag)) stack.push(element);
  }
  return root;
}

function rawText(node) {
  if (!node) return '';
  if (node.type === 'text') return node.text;
  if (node.type !== 'element') return '';
  if (node.tag === 'script' || node.tag === 'style') return '';
  if (node.tag === 'br') return '\n';
  return node.children.map(rawText).join('');
}

function escapeMarkdownText(text) {
  return String(text ?? '').replace(/<(?=[A-Za-z/!?])/g, '\\<');
}

function renderTextNode(text) {
  return escapeMarkdownText(String(text ?? '').replace(/\s+/g, ' '));
}

function wrapInline(marker, raw) {
  const cleaned = String(raw ?? '').replace(/\s+/g, ' ');
  const trimmed = cleaned.trim();
  if (!trimmed) return cleaned ? ' ' : '';
  const lead = /^\s/.test(cleaned) ? ' ' : '';
  const trail = /\s$/.test(cleaned) ? ' ' : '';
  return `${lead}${marker}${trimmed}${marker}${trail}`;
}

function renderInlineCode(text) {
  const code = String(text ?? '').replace(/\n/g, ' ');
  if (!code) return '';
  let maxRun = 0;
  for (const match of code.matchAll(/`+/g)) maxRun = Math.max(maxRun, match[0].length);
  const fence = '`'.repeat(maxRun + 1);
  const needsPad = /^`|`$/.test(code) || (/^ /.test(code) && / $/.test(code) && code.trim() !== '');
  return needsPad ? `${fence} ${code} ${fence}` : `${fence}${code}${fence}`;
}

function formatLinkDestination(url) {
  const clean = String(url).trim();
  if (/[\s<>()]/.test(clean)) {
    return `<${clean.replace(/</g, '%3C').replace(/>/g, '%3E')}>`;
  }
  return clean;
}

function renderAnchor(node) {
  const href = safeUrl(node.attrs?.href);
  const labelRaw = renderInlineChildren(node).replace(/\s+/g, ' ').trim();
  if (!href) return labelRaw;
  const text = (labelRaw || href).replace(/([\[\]])/g, '\\$1');
  return `[${text}](${formatLinkDestination(href)})`;
}

function renderImage(node) {
  const src = safeUrl(node.attrs?.src);
  const alt = String(node.attrs?.alt ?? renderInlineChildren(node) ?? '').trim();
  if (!src) return alt;
  return `![${alt.replace(/\]/g, '\\]')}](${formatLinkDestination(src)})`;
}

function renderInlineNode(node) {
  if (!node) return '';
  if (node.type === 'text') return renderTextNode(node.text);
  if (node.type !== 'element') return '';
  const tag = node.tag;
  if (tag === 'script' || tag === 'style') return '';
  if (tag === 'br') return '\n';
  if (tag === 'strong' || tag === 'b') return wrapInline('**', renderInlineChildren(node));
  if (tag === 'em' || tag === 'i') return wrapInline('*', renderInlineChildren(node));
  if (tag === 'del' || tag === 's' || tag === 'strike') return wrapInline('~~', renderInlineChildren(node));
  if (tag === 'code') return renderInlineCode(rawText(node));
  if (tag === 'a') return renderAnchor(node);
  if (tag === 'img') return renderImage(node);
  if (tag === 'hr') return '\n\n---\n\n';
  return renderInlineChildren(node);
}

function renderInlineChildren(node) {
  return (node?.children ?? []).map(renderInlineNode).join('');
}

function isBlockElement(node) {
  if (!node || node.type !== 'element') return false;
  if (INLINE_TAGS.has(node.tag)) return false;
  if (BLOCK_TAGS.has(node.tag)) return true;
  let found = false;
  const walk = (children) => {
    for (const child of children) {
      if (found || !child || child.type !== 'element') continue;
      if (BLOCK_TAGS.has(child.tag)) {
        found = true;
        return;
      }
      if (INLINE_TAGS.has(child.tag)) continue;
      walk(child.children);
    }
  };
  walk(node.children);
  return found;
}

function renderBlocks(nodes) {
  const blocks = [];
  let inlineBuf = '';
  const flush = () => {
    const text = inlineBuf.replace(/\s+/g, ' ').trim();
    if (text) blocks.push(text);
    inlineBuf = '';
  };
  for (const node of nodes ?? []) {
    if (!node) continue;
    if (node.type === 'text') {
      inlineBuf += renderTextNode(node.text);
      continue;
    }
    if (node.type !== 'element') continue;
    if (node.tag === 'script' || node.tag === 'style') continue;
    if (isBlockElement(node)) {
      flush();
      const rendered = renderBlockElement(node);
      if (rendered && rendered.trim()) blocks.push(rendered);
    } else {
      inlineBuf += renderInlineNode(node);
    }
  }
  flush();
  return blocks.join('\n\n').replace(/\n{3,}/g, '\n\n');
}

function renderPre(node) {
  let codeEl = null;
  const findCode = (children) => {
    for (const child of children) {
      if (codeEl) return;
      if (child.type === 'element' && child.tag === 'code') {
        codeEl = child;
        return;
      }
      if (child.type === 'element') findCode(child.children);
    }
  };
  findCode(node.children);
  let code = rawText(codeEl ?? node).replace(/\r\n?/g, '\n');
  if (code.endsWith('\n')) code = code.slice(0, -1);
  const classAttr = String(codeEl?.attrs?.class ?? node.attrs?.class ?? '').trim();
  const langMatch = classAttr.match(/(?:^|\s)language-([A-Za-z0-9_+-]+)/);
  const lang = langMatch ? langMatch[1] : '';
  let maxRun = 0;
  for (const match of code.matchAll(/`+/g)) maxRun = Math.max(maxRun, match[0].length);
  const fence = '`'.repeat(Math.max(3, maxRun + 1));
  if (!code) return `${fence}${lang}\n${fence}`;
  return `${fence}${lang}\n${code}\n${fence}`;
}

function renderMarkdownList(node, ordered) {
  const items = [];
  const collect = (children) => {
    for (const child of children) {
      if (!child || child.type !== 'element') continue;
      if (child.tag === 'li') items.push(child);
      else if (child.tag === 'ul' || child.tag === 'ol') collect(child.children);
    }
  };
  collect(node.children);
  const lines = [];
  let index = 0;
  for (const li of items) {
    index += 1;
    const blocks = [];
    const nested = [];
    let inlineBuf = '';
    const flush = () => {
      const text = inlineBuf.replace(/\s+/g, ' ').trim();
      if (text) blocks.push(text);
      inlineBuf = '';
    };
    for (const child of li.children) {
      if (!child) continue;
      if (child.type === 'text') {
        inlineBuf += renderTextNode(child.text);
        continue;
      }
      if (child.type !== 'element') continue;
      if (child.tag === 'ul' || child.tag === 'ol') {
        flush();
        nested.push(child);
        continue;
      }
      if (child.tag === 'p' || child.tag === 'div' || child.tag === 'pre' || child.tag === 'blockquote'
        || child.tag === 'table' || /^h[1-6]$/.test(child.tag) || child.tag === 'hr') {
        flush();
        const rendered = renderBlockElement(child);
        if (rendered && rendered.trim()) blocks.push(rendered.trim());
        continue;
      }
      if (isBlockElement(child)) {
        flush();
        const rendered = renderBlockElement(child);
        if (rendered && rendered.trim()) blocks.push(rendered.trim());
        continue;
      }
      inlineBuf += renderInlineNode(child);
    }
    flush();
    const contentParts = blocks.filter(Boolean);
    const content = contentParts.join('\n').replace(/\n{2,}/g, '\n').trim();
    const marker = ordered ? `${index}. ` : '- ';
    const pad = ' '.repeat(marker.length);
    const contentLines = content ? content.split('\n') : [''];
    lines.push(`${marker}${contentLines[0]}`);
    for (let k = 1; k < contentLines.length; k += 1) {
      lines.push(`${pad}${contentLines[k]}`);
    }
    for (const sub of nested) {
      const subMarkdown = renderMarkdownList(sub, sub.tag === 'ol');
      for (const subLine of subMarkdown.split('\n')) lines.push(`  ${subLine}`);
    }
  }
  return lines.join('\n');
}

function renderTable(node) {
  const rows = [];
  const collect = (children) => {
    for (const child of children) {
      if (!child || child.type !== 'element') continue;
      if (child.tag === 'tr') rows.push(child);
      else if (child.tag === 'thead' || child.tag === 'tbody' || child.tag === 'tfoot') collect(child.children);
    }
  };
  collect(node.children);
  if (!rows.length) return '';
  const matrix = rows.map((row) => row.children
    .filter((cell) => cell && cell.type === 'element' && (cell.tag === 'th' || cell.tag === 'td'))
    .map((cell) => renderInlineChildren(cell).replace(/\s+/g, ' ').trim().replace(/\|/g, '\\|').replace(/\n/g, ' ')));
  const columnCount = Math.max(...matrix.map((cells) => cells.length));
  if (!columnCount) return '';
  const padRow = (cells) => {
    const out = [];
    for (let c = 0; c < columnCount; c += 1) out.push(cells[c] ?? '');
    return out;
  };
  const header = padRow(matrix[0]);
  const body = matrix.slice(1).map(padRow);
  const lines = [
    `| ${header.join(' | ')} |`,
    `| ${Array.from({ length: columnCount }, () => '---').join(' | ')} |`,
    ...body.map((cells) => `| ${cells.join(' | ')} |`),
  ];
  return lines.join('\n');
}

function renderBlockElement(node) {
  const tag = node.tag;
  if (/^h[1-6]$/.test(tag)) {
    const level = Number(tag.slice(1));
    const text = renderInlineChildren(node).replace(/\s+/g, ' ').trim();
    if (!text) return '';
    return `${'#'.repeat(level)} ${text}`;
  }
  if (tag === 'p') return renderInlineChildren(node).trim();
  if (tag === 'hr') return '---';
  if (tag === 'pre') return renderPre(node);
  if (tag === 'blockquote') {
    const inner = renderBlocks(node.children);
    return inner.split('\n').map((line) => (line ? `> ${line}` : '>')).join('\n');
  }
  if (tag === 'ul') return renderMarkdownList(node, false);
  if (tag === 'ol') return renderMarkdownList(node, true);
  if (tag === 'table') return renderTable(node);
  if (tag === 'script' || tag === 'style') return '';
  return renderBlocks(node.children);
}

export function storageToMarkdown(storageHtml) {
  const root = parseStorageHtml(storageHtml);
  return renderBlocks(root.children).replace(/\n{3,}/g, '\n\n').trim();
}
