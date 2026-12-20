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
    .replace(/\\([\\`*_{}\[\]()#+\-.!|>~])/g, '$1');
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
    if (ch === '\\' && i + 1 < src.length && /[\\`*_{}\[\]()#+\-.!|>~]/.test(src[i + 1])) {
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
