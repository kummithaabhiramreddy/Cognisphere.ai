'use strict';

/**
 * CogniSphere AI — Typed Content Block Parser & Validator
 *
 * Converts AI response text (Markdown + fenced code/output/mermaid/chart + LaTeX math + tables)
 * into a validated, ordered array of independent typed blocks:
 *   heading | text | list | quote | code | output | math | table | diagram | chart | image
 */

const VALID_TYPES = new Set([
  'heading', 'text', 'list', 'quote', 'code', 'output',
  'math', 'table', 'diagram', 'chart', 'image',
]);

function validateBlock(block) {
  if (!block || typeof block !== 'object') return null;
  const type = String(block.type || '').toLowerCase();
  if (!VALID_TYPES.has(type)) return null;
  if (type === 'table') {
    const headers = Array.isArray(block.headers) ? block.headers.map((h) => String(h ?? '').trim()) : [];
    const rows = Array.isArray(block.rows)
      ? block.rows.map((r) => (Array.isArray(r) ? r.map((c) => String(c ?? '').trim()) : []))
      : [];
    if (!headers.length && !rows.length) return null;
    return { type: 'table', headers, rows };
  }
  if (type === 'list') {
    const items = Array.isArray(block.items) ? block.items.map((x) => String(x ?? '').trim()).filter(Boolean) : [];
    if (!items.length) return null;
    return { type: 'list', ordered: Boolean(block.ordered), items };
  }
  if (type === 'heading') {
    const content = String(block.content || '').trim();
    if (!content) return null;
    return { type: 'heading', level: Math.min(6, Math.max(1, Number(block.level) || 2)), content };
  }
  if (type === 'code') {
    const content = String(block.content ?? '');
    if (!content.trim()) return null;
    return { type: 'code', language: String(block.language || 'text').toLowerCase(), content };
  }
  if (type === 'chart') {
    const content = typeof block.content === 'string' ? block.content : JSON.stringify(block.content || {});
    if (!content.trim()) return null;
    return { type: 'chart', content };
  }
  if (type === 'diagram') {
    const content = String(block.content || '').trim();
    if (!content) return null;
    return { type: 'diagram', format: String(block.format || 'mermaid'), content };
  }
  if (type === 'image') {
    const url = String(block.url || block.src || '').trim();
    if (!url || !/^https?:\/\//i.test(url)) return null;
    return { type: 'image', url, alt: String(block.alt || '').trim() };
  }
  const content = String(block.content || '').trim();
  if (!content) return null;
  return { type, content };
}

function validateBlocks(blocks) {
  if (!Array.isArray(blocks)) return [];
  return blocks.map(validateBlock).filter(Boolean);
}

function parseTableLines(lines) {
  const cleanRow = (line) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
  if (lines.length < 2) return null;
  if (!/^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?$/.test(lines[1].trim())) return null;
  const headers = cleanRow(lines[0]);
  const rows = lines.slice(2).map(cleanRow).filter((r) => r.some((c) => c !== ''));
  return { type: 'table', headers, rows };
}

function parseTextToTypedBlocks(rawText) {
  const src = String(rawText || '').replace(/\r\n/g, '\n');
  if (!src.trim()) return [];
  const lines = src.split('\n');
  const blocks = [];
  let textBuf = [];

  const flushText = () => {
    const joined = textBuf.join('\n').trim();
    if (joined) blocks.push({ type: 'text', content: joined });
    textBuf = [];
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    // 1. Fenced code / output / mermaid / chart block
    const fenceMatch = trimmed.match(/^```([a-zA-Z0-9_+#.-]*)\s*$/);
    if (fenceMatch) {
      flushText();
      const lang = (fenceMatch[1] || 'text').toLowerCase();
      const bodyLines = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i].trim())) {
        bodyLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++; // skip closing fence
      const body = bodyLines.join('\n');
      if (/^(?:output|stdout|console|terminal|result)$/.test(lang)) {
        blocks.push({ type: 'output', content: body });
      } else if (lang === 'mermaid') {
        blocks.push({ type: 'diagram', format: 'mermaid', content: body });
      } else if (lang === 'chart' || lang === 'chartjs') {
        blocks.push({ type: 'chart', content: body });
      } else {
        blocks.push({ type: 'code', language: lang || 'text', content: body });
      }
      continue;
    }

    // 2. Display LaTeX math block: $$ ... $$ or \[ ... \]
    if (/^\$\$/.test(trimmed) || /^\\\[/.test(trimmed)) {
      flushText();
      const isBracket = /^\\\[/.test(trimmed);
      const endRe = isBracket ? /\\\]\s*$/ : /\$\$\s*$/;
      if (trimmed.length > 2 && endRe.test(trimmed.slice(2))) {
        blocks.push({ type: 'math', content: trimmed.replace(/^\$\$|\\\[/, '').replace(/\$\$|\\\]$/, '').trim() });
        i++;
        continue;
      }
      const mLines = [trimmed.replace(/^\$\$|\\\[/, '')];
      i++;
      while (i < lines.length && !endRe.test(lines[i].trim())) {
        mLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) {
        mLines.push(lines[i].replace(endRe, ''));
        i++;
      }
      blocks.push({ type: 'math', content: mLines.join('\n').trim() });
      continue;
    }

    // 3. Markdown heading
    const hMatch = trimmed.match(/^(#{1,6})\s+(.+)$/);
    if (hMatch) {
      flushText();
      blocks.push({ type: 'heading', level: hMatch[1].length, content: hMatch[2].trim() });
      i++;
      continue;
    }

    // 4. Markdown table
    if (trimmed.includes('|') && i + 1 < lines.length && /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?$/.test(lines[i + 1].trim())) {
      flushText();
      const tLines = [lines[i], lines[i + 1]];
      i += 2;
      while (i < lines.length && lines[i].trim().includes('|')) {
        tLines.push(lines[i]);
        i++;
      }
      const tbl = parseTableLines(tLines);
      if (tbl) blocks.push(tbl);
      continue;
    }

    // 5. Blockquote
    if (/^>\s?/.test(trimmed)) {
      flushText();
      const qLines = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        qLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      blocks.push({ type: 'quote', content: qLines.join('\n').trim() });
      continue;
    }

    // 6. Ordered or unordered list
    if (/^(?:[-*+]|\d+[.)])\s+/.test(trimmed)) {
      flushText();
      const ordered = /^\d+[.)]\s+/.test(trimmed);
      const items = [];
      while (i < lines.length && /^(?:[-*+]|\d+[.)])\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^(?:[-*+]|\d+[.)])\s+/, '').trim());
        i++;
      }
      blocks.push({ type: 'list', ordered, items });
      continue;
    }

    // 7. Blank line separates text buffers
    if (!trimmed) {
      if (textBuf.length && textBuf[textBuf.length - 1] !== '') textBuf.push('');
      i++;
      continue;
    }

    // 8. Standalone image markdown (preserved as image metadata only if https URL)
    const imgMatch = trimmed.match(/^!\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)$/);
    if (imgMatch) {
      flushText();
      blocks.push({ type: 'image', alt: imgMatch[1], url: imgMatch[2] });
      i++;
      continue;
    }

    textBuf.push(line);
    i++;
  }
  flushText();
  return validateBlocks(blocks);
}

module.exports = {
  VALID_TYPES,
  validateBlock,
  validateBlocks,
  parseTextToTypedBlocks,
};
