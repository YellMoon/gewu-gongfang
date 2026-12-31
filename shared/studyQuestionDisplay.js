'use strict';

const OPTION_SEPARATOR = '[\\.\\uff0e\\u3001\\u3002\\)\\uff09:\\uff1a]';
const OPTION_SHORT_TEXT_LIMIT = 12;
const OPTION_MEDIUM_TEXT_LIMIT = 28;
const OPTION_LABEL = new RegExp(`^([A-G])${OPTION_SEPARATOR}\\s*([\\s\\S]*)$`, 'i');
const OPTION_LABEL_ONLY = new RegExp(`^\\s*([A-G])(?:${OPTION_SEPARATOR})?\\s*$`, 'i');
const PACKED_OPTION_LABEL = new RegExp(`(^|[\\r\\n\\t\\f])\\s*([A-G])${OPTION_SEPARATOR}\\s*`, 'g');
const SAFE_ASSET_KEY = /^[A-Za-z0-9][A-Za-z0-9._-]{0,511}$/;
const SAFE_COLOR = /^#[0-9a-f]{3,8}$/i;
const SAFE_FONT_SIZE = /^(?:12|14|16|18|20|24|28|32)px$/;
const SAFE_FONT_FAMILY = new Set(['SimSun', 'Microsoft YaHei', 'KaiTi', 'FangSong', 'Arial', 'Times New Roman']);
const SAFE_TEXT_ALIGN = new Set(['left', 'center', 'right', 'justify']);
const SAFE_LINE_HEIGHT = new Set(['1', '1.25', '1.5', '1.75', '2']);
const MAX_RENDER_DEPTH = 40;
const QUESTION_ASSET_REF = /question-asset:\/\/([0-9a-f]{64})/gi;
const QUESTION_ASSET_IMAGE = /<img\b([^>]*?)\bsrc\s*=\s*(["'])question-asset:\/\/([0-9a-f]{64})\2([^>]*)>/gi;
const QUESTION_MEDIA_PENDING = String.fromCharCode(22270, 29255, 26242, 26410, 21152, 36733);

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function resolveQuestionAssetRefs(value, paths = {}) {
  const source = String(value || '');
  const visiblePlaceholder = attributes => {
    const alt = String(attributes || '').match(/\balt\s*=\s*(["'])(.*?)\1/i)?.[2]?.trim();
    const label = alt ? `${QUESTION_MEDIA_PENDING}${String.fromCharCode(65306)}${alt}` : QUESTION_MEDIA_PENDING;
    return `<span class="question-media-placeholder">${escapeHtml(label)}</span>`;
  };
  return source
    .replace(QUESTION_ASSET_IMAGE, (_match, before, _quote, assetKey, after) => {
      const resolved = typeof paths?.[assetKey] === 'string' ? paths[assetKey].trim() : '';
      if (!resolved) return visiblePlaceholder(`${before || ''}${after || ''}`);
      // RichText owns its internal image nodes, so outer WXSS image selectors
      // do not provide the desktop renderer's responsive bounds here.
      const attributes = `${before || ''}${after || ''}`.replace(/\/\s*$/, '')
        .replace(/\s(?:style|width|height)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
      return `<img${attributes} src="${escapeHtml(resolved)}" style="max-width:100%;height:auto;vertical-align:middle;object-fit:contain;">`;
    })
    .replace(QUESTION_ASSET_REF, (_match, assetKey) => {
      const resolved = typeof paths?.[assetKey] === 'string' ? paths[assetKey].trim() : '';
      return resolved ? escapeHtml(resolved) : `<span class="question-media-placeholder">${QUESTION_MEDIA_PENDING}</span>`;
    });
}

function normalizeOptionLabel(value, index) {
  const raw = String(value || '').trim();
  const label = raw.match(OPTION_LABEL_ONLY)?.[1];
  if (label) return label.toUpperCase();
  return raw ? raw.toUpperCase() : String.fromCharCode(65 + index);
}

function normalizeOption(option, index) {
  if (typeof option === 'string') {
    const value = option.trim();
    const match = value.match(OPTION_LABEL);
    return {
      label: normalizeOptionLabel(match?.[1], index),
      content: (match?.[2] || value).trim(),
    };
  }
  return {
    label: normalizeOptionLabel(option?.label, index),
    content: String(option?.content || option?.text || '').trim(),
  };
}

function splitPackedOption(option) {
  const raw = `${option.label}. ${option.content}`;
  const labels = Array.from(raw.matchAll(PACKED_OPTION_LABEL)).map(match => {
    const prefix = match[1] || '';
    const labelStart = (match.index || 0) + prefix.length;
    return {
      label: match[2].toUpperCase(),
      labelStart,
      contentStart: labelStart + match[2].length + match[0].slice(prefix.length + match[2].length).length,
    };
  });
  if (labels.length < 2) return [option];
  const split = labels.map((match, index) => ({
    label: match.label,
    content: raw.slice(match.contentStart, labels[index + 1]?.labelStart ?? raw.length).trim(),
  })).filter(item => item.content);
  return split.length >= 2 ? split : [option];
}

function splitPackedOptions(options) {
  const expanded = options.flatMap(splitPackedOption);
  return expanded.length >= options.length ? expanded : options;
}

function normalizeOptions(options) {
  const rows = (Array.isArray(options) ? options : [])
    .map(normalizeOption)
    .filter(option => option.content);
  return splitPackedOptions(rows);
}

function isImageOnlyOption(value) {
  const html = String(value || '').trim();
  if (!/<img\b/i.test(html)) return false;
  return html
    .replace(/<img\b[^>]*>/gi, '')
    .replace(/<br\s*\/?>/gi, '')
    .replace(/&nbsp;/gi, '')
    .trim() === '';
}

function visibleOptionText(value) {
  return String(value || '')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;|&#160;|&#xa0;/gi, ' ')
    .replace(/&(?:amp|lt|gt|quot|apos);/gi, 'x')
    .replace(/&#x[0-9a-f]+;|&#\d+;/gi, 'x')
    .replace(/\s+/g, ' ')
    .trim();
}

function classifyOptionLength(options) {
  const rows = Array.isArray(options) ? options : [];
  let maxLength = 0;
  for (const option of rows) {
    maxLength = Math.max(maxLength, Array.from(visibleOptionText(option?.content)).length);
  }
  if (maxLength <= OPTION_SHORT_TEXT_LIMIT) return 'short';
  if (maxLength <= OPTION_MEDIUM_TEXT_LIMIT) return 'medium';
  return 'long';
}

function columnsForOptions(options) {
  const rows = Array.isArray(options) ? options : [];
  if (rows.length > 4 || rows.length < 2 || rows.length === 3) return 1;
  if (rows.length === 4 && rows.every(option => isImageOnlyOption(option?.content))) return 4;
  const lengthClass = classifyOptionLength(rows);
  const maxLength = Math.max(...rows.map(option => Array.from(visibleOptionText(option?.content)).length));
  if (rows.length === 4) {
    // The desktop has more horizontal room. On a phone, four text columns are
    // only readable when every option is genuinely brief (for example a
    // number, symbol or short unit); longer options use two rows instead.
    if (maxLength <= 6) return 4;
    if (lengthClass !== 'long') return 2;
    return 1;
  }
  if (rows.length === 2 && lengthClass !== 'long') return 2;
  return 1;
}

const BARE_LATEX_COMMANDS = Object.freeze([
  'prime', 'alpha', 'beta', 'gamma', 'delta', 'epsilon', 'varepsilon', 'zeta', 'eta', 'theta',
  'vartheta', 'iota', 'kappa', 'lambda', 'mu', 'nu', 'xi', 'omicron', 'pi', 'varpi',
  'rho', 'varrho', 'sigma', 'varsigma', 'tau', 'upsilon', 'phi', 'varphi', 'chi', 'psi',
  'omega', 'Gamma', 'Delta', 'Theta', 'Lambda', 'Xi', 'Pi', 'Sigma', 'Upsilon', 'Phi',
  'Psi', 'Omega', 'times', 'cdot', 'div', 'pm', 'mp', 'le', 'leq', 'ge',
  'geq', 'neq', 'ne', 'approx', 'sim', 'simeq', 'equiv', 'propto', 'infty', 'degree',
  'sum', 'prod', 'int', 'partial', 'nabla', 'sqrt', 'rightarrow', 'to', 'leftarrow', 'leftrightarrow',
  'Rightarrow', 'Leftarrow', 'parallel', 'perp', 'angle', 'because', 'therefore', 'langle', 'rangle', 'in',
  'notin', 'ni', 'subset', 'subseteq', 'supset', 'supseteq', 'cup', 'cap', 'emptyset', 'varnothing',
  'cdots', 'ldots', 'dots',
  'vec', 'overrightarrow', 'overleftarrow',
  'overline', 'bar', 'underline', 'hat', 'widehat', 'tilde', 'widetilde', 'dot', 'ddot',
  'sin', 'cos', 'tan', 'cot', 'sec', 'csc', 'ln', 'log', 'exp', 'lim', 'max', 'min',
].sort((left, right) => right.length - left.length));

// Legacy questions can contain commands without math delimiters. Consume
// balanced groups together so nested roots and fractions stay intact.
function protectBareLatex(value, protect) {
  const commands = new RegExp('\\\\(?:d?frac|tfrac|overset|' + BARE_LATEX_COMMANDS.join('|') + ')(?![A-Za-z])', 'g');
  let result = '', offset = 0, match;
  while ((match = commands.exec(value))) {
    let end = commands.lastIndex;
    while (end < value.length) {
      let start = end;
      while (/[ \t]/.test(value[start] || '')) start += 1;
      const open = value[start];
      if (open !== '{' && open !== '[') break;
      const close = open === '{' ? '}' : ']';
      let depth = 1, pos = start + 1;
      for (; pos < value.length && depth; pos += 1) {
        if (value[pos] === '\\') pos += 1;
        else if (value[pos] === open) depth += 1;
        else if (value[pos] === close) depth -= 1;
        else if (value[pos] === '\n' || value[pos] === '\r') break;
      }
      if (depth) break;
      end = pos;
    }
    result += value.slice(offset, match.index) + protect(value.slice(match.index, end));
    offset = commands.lastIndex = end;
  }
  return result + value.slice(offset);
}

// Keep input as escaped data until the browser typesets it with desktop KaTeX.
function renderLatex(value) {
  const text = escapeHtml(String(value || '').trim());
  return '<span class="question-formula" data-latex="' + text + '">' + text + '</span>';
}

function safeWebHref(value) {
  const href = String(value || '').trim();
  return /^(?:https?:\/\/|\/(?!\/)|#[A-Za-z0-9_-]+$)/i.test(href) ? href : '';
}

function applyMarks(html, marks) {
  let result = html;
  for (const mark of Array.isArray(marks) ? marks : []) {
    const type = String(mark?.type || '');
    const attrs = mark?.attrs && typeof mark.attrs === 'object' ? mark.attrs : {};
    if (type === 'bold') result = `<strong>${result}</strong>`;
    else if (type === 'italic') result = `<em>${result}</em>`;
    else if (type === 'underline') result = `<u>${result}</u>`;
    else if (type === 'strike') result = `<s>${result}</s>`;
    else if (type === 'code') result = `<code>${result}</code>`;
    else if (type === 'subscript') result = `<sub>${result}</sub>`;
    else if (type === 'superscript') result = `<sup>${result}</sup>`;
    else if (type === 'highlight' && (!attrs.color || SAFE_COLOR.test(String(attrs.color)))) {
      result = `<span style="background-color:${escapeHtml(attrs.color || '#fff3a3')}">${result}</span>`;
    } else if (type === 'fontFamily' && SAFE_FONT_FAMILY.has(String(attrs.fontFamily))) {
      result = `<span style="font-family:${escapeHtml(attrs.fontFamily)}">${result}</span>`;
    } else if (type === 'fontSize' && SAFE_FONT_SIZE.test(String(attrs.fontSize))) {
      result = `<span style="font-size:${escapeHtml(attrs.fontSize)}">${result}</span>`;
    } else if (type === 'textStyle') {
      const styles = [];
      if (SAFE_COLOR.test(String(attrs.color || ''))) styles.push(`color:${attrs.color}`);
      if (SAFE_FONT_FAMILY.has(String(attrs.fontFamily))) styles.push(`font-family:${attrs.fontFamily}`);
      if (SAFE_FONT_SIZE.test(String(attrs.fontSize || ''))) styles.push(`font-size:${attrs.fontSize}`);
      if (styles.length) result = `<span style="${escapeHtml(styles.join(';'))}">${result}</span>`;
    } else if (type === 'link') {
      const href = safeWebHref(attrs.href);
      if (href) result = `<a href="${escapeHtml(href)}">${result}</a>`;
    }
  }
  return result;
}

function blockStyle(attrs) {
  const styles = [];
  if (SAFE_TEXT_ALIGN.has(String(attrs?.textAlign))) styles.push(`text-align:${attrs.textAlign}`);
  if (SAFE_LINE_HEIGHT.has(String(attrs?.lineHeight))) styles.push(`line-height:${attrs.lineHeight}`);
  if (Number.isInteger(attrs?.indent) && attrs.indent > 0 && attrs.indent <= 8) styles.push(`padding-left:${attrs.indent * 2}em`);
  return styles.length ? ` style="${escapeHtml(styles.join(';'))}"` : '';
}

function tableTag(name, attrs = {}) {
  if (name === 'table') return '<table style="border-collapse:collapse;width:100%;margin:6px 0">';
  if (name === 'tr') return '<tr>';
  const spans = ['colspan', 'rowspan'].map(key => Number.isInteger(attrs[key]) && attrs[key] > 0 && attrs[key] <= 1000 ? ` ${key}="${attrs[key]}"` : '').join('');
  return `<${name}${spans} style="border:1px solid #777;padding:4px;vertical-align:top">`;
}

// Retain the Word drawing's display size, not the bitmap's pixel count.
// Use the same bounds as the question document contract.
function imageSizeAttributes(width, height) {
  const valid = value => Number.isFinite(value) && value > 0 && value <= 10000;
  if (!valid(width)) return '';
  return ` width="${width}"` + (valid(height) ? ` height="${height}"` : '');
}

function renderStructuredNode(node, state, depth = 0) {
  if (!node || typeof node !== 'object' || depth > MAX_RENDER_DEPTH || state.ancestors.has(node)) return '';
  state.ancestors.add(node);
  const type = String(node.type || '');
  let html = '';
  if (type === 'text') {
    html = applyMarks(escapeHtml(node.text), node.marks);
  } else if (type === 'formula' || type === 'formulaBlock') {
    // Paragraphs and hardBreak nodes own exam line breaks; formula metadata does not.
    html = renderLatex(node.attrs?.canonicalLatex || node.canonicalLatex || node.latex);
  } else if (type === 'image') {
    const assetKey = String(node.attrs?.assetKey || '');
    if (SAFE_ASSET_KEY.test(assetKey)) {
      const alt = escapeHtml(node.attrs?.alt || '');
      const size = imageSizeAttributes(node.attrs.width, node.attrs.height);
      html = `<img src="question-asset://${escapeHtml(assetKey)}" alt="${alt}"${size} />`;
    }
  } else if (type === 'hardBreak') {
    html = '<br />';
  } else if (type === 'horizontalRule') {
    html = '<hr />';
  } else {
    const children = (Array.isArray(node.content) ? node.content : [])
      .map(child => renderStructuredNode(child, state, depth + 1)).join('');
    const style = blockStyle(node.attrs);
    if (type === 'doc') html = children;
    else if (['table', 'tableRow', 'tableCell', 'tableHeader'].includes(type)) {
      const tag = { table: 'table', tableRow: 'tr', tableCell: 'td', tableHeader: 'th' }[type];
      html = `${tableTag(tag, node.attrs)}${children}</${tag}>`;
    }
    else if (type === 'paragraph') html = `<p${style}>${children}</p>`;
    else if (type === 'heading') {
      const level = Math.min(6, Math.max(1, Number(node.attrs?.level) || 2));
      html = `<h${level}${style}>${children}</h${level}>`;
    } else if (type === 'bulletList') html = `<ul>${children}</ul>`;
    else if (type === 'orderedList') {
      const start = Number.isInteger(node.attrs?.start) && node.attrs.start > 1 ? ` start="${node.attrs.start}"` : '';
      html = `<ol${start}>${children}</ol>`;
    } else if (type === 'listItem') html = `<li>${children}</li>`;
    else if (type === 'blockquote') html = `<blockquote>${children}</blockquote>`;
    else if (type === 'codeBlock') html = `<pre><code>${children}</code></pre>`;
    else html = children;
  }
  state.ancestors.delete(node);
  return html;
}

function structuredDocToHtml(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.type !== 'doc') return '';
  return renderStructuredNode(value, { ancestors: new Set() });
}

function validRichSections(value) {
  return value && typeof value === 'object' && !Array.isArray(value)
    && value.version === 1 && value.type === 'question-document'
    && value.sections && typeof value.sections === 'object' && !Array.isArray(value.sections)
    ? value.sections : null;
}

function decodeLegacyEntities(value) {
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  return String(value || '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (_all, entity) => {
    if (entity[0] === '#') {
      const code = entity[1].toLowerCase() === 'x' ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    }
    return named[entity.toLowerCase()] || '';
  });
}

function decodeLegacyLatexAttribute(value) {
  const decoded = decodeLegacyEntities(value);
  if (!/%[0-9a-f]{2}/i.test(decoded)) return decoded;
  try { return decodeURIComponent(decoded); } catch { return decoded; }
}

function renderLegacyRichText(value) {
  const formulaTokens = [];
  const protectFormula = latex => {
    const html = renderLatex(decodeLegacyEntities(latex));
    const token = `@@QUESTION_FORMULA_${formulaTokens.length}@@`;
    formulaTokens.push(html);
    return token;
  };

  let source = String(value || '')
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<!--?[\s\S]*?-->/g, '');
  source = source
    .replace(/<span\b[^>]*data-latex=["']([^"']+)["'][^>]*>\s*<\/span>/gi, (_match, latex) => protectFormula(decodeLegacyLatexAttribute(latex)))
    .replace(/\$\$([\s\S]*?)\$\$/g, (_match, latex) => protectFormula(latex))
    .replace(/\\\[([\s\S]*?)\\\]/g, (_match, latex) => protectFormula(latex))
    .replace(/\\\(([^\r\n]*?)\\\)/g, (_match, latex) => protectFormula(latex))
    .replace(/\$([^$\r\n]+?)\$/g, (_match, latex) => protectFormula(latex));

  const tagTokens = [];
  const protectTag = html => {
    const token = `@@QUESTION_HTML_${tagTokens.length}@@`;
    tagTokens.push(html);
    return token;
  };
  source = source.replace(/<img\b([^>]*)>/gi, (_match, attrs) => {
    const srcMatch = String(attrs || '').match(/\bsrc\s*=\s*(["'])(.*?)\1/i);
    const assetMatch = String(srcMatch?.[2] || '').match(/^question-asset:\/\/([0-9a-f]{64})$/i);
    if (!assetMatch) return '';
    const altMatch = String(attrs || '').match(/\balt\s*=\s*(["'])(.*?)\1/i);
    const width = attrs.match(/\swidth\s*=\s*(["'])(\d+(?:\.\d+)?)\1/i);
    const height = attrs.match(/\sheight\s*=\s*(["'])(\d+(?:\.\d+)?)\1/i);
    const size = imageSizeAttributes(Number(width?.[2]), Number(height?.[2]));
    return protectTag(`<img src="question-asset://${assetMatch[1]}" alt="${escapeHtml(altMatch?.[2] || '')}"${size} />`);
  });
  source = source.replace(/<\s*(\/?)\s*(p|br|strong|b|em|i|u|s|sub|sup|ul|ol|li|blockquote|code|pre|hr|table|thead|tbody|tr|td|th)\b[^>]*>/gi, (_match, closing, rawName) => {
    const name = String(rawName).toLowerCase();
    if (['br', 'hr'].includes(name)) return protectTag(`<${name} />`);
    if (!closing && ['table', 'tr', 'td', 'th'].includes(name)) {
      const attrs = {};
      for (const key of ['colspan', 'rowspan']) {
        const match = _match.match(new RegExp(`\\b${key}\\s*=\\s*["']([1-9]\\d{0,3})["']`, 'i'));
        if (match) attrs[key] = Number(match[1]);
      }
      return protectTag(tableTag(name, attrs));
    }
    return protectTag(closing ? `</${name}>` : `<${name}>`);
  });
  source = protectBareLatex(source.replace(/<[^>]*>/g, ''), protectFormula);
  source = escapeHtml(decodeLegacyEntities(source)).replace(/\r\n?|\n/g, '<br />');
  source = source.replace(/@@QUESTION_HTML_(\d+)@@/g, (_match, index) => tagTokens[Number(index)] || '');
  return source.replace(/@@QUESTION_FORMULA_(\d+)@@/g, (_match, index) => formulaTokens[Number(index)] || '');
}

function hasRenderableQuestionContent(value) {
  const source = String(value || '');
  if (/<img\b/i.test(source)) return true;
  const visibleText = decodeLegacyEntities(source.replace(/<[^>]*>/g, ''))
    .replace(/[\s\u200b-\u200d\ufeff]/gi, '');
  return Boolean(visibleText);
}

function hasQuestionAnswerContent(display) {
  if (!display || typeof display !== 'object') return false;
  return hasRenderableQuestionContent(display.answer)
    || hasRenderableQuestionContent(display.explanation)
    || (Array.isArray(display.subQuestions)
      && display.subQuestions.some(subQuestion => hasRenderableQuestionContent(subQuestion?.answer)));
}

function legacyDisplay(question) {
  const options = normalizeOptions(question?.options).map(option => ({
    ...option,
    content: renderLegacyRichText(option.content),
  }));
  return {
    stem: renderLegacyRichText(question?.stemPreview ?? question?.stem ?? ''),
    options,
    subQuestions: [],
    answer: renderLegacyRichText(question?.answer ?? ''),
    explanation: renderLegacyRichText(question?.explanation ?? question?.analysis ?? ''),
    structured: false,
  };
}

function createQuestionDisplay(question) {
  const fallback = legacyDisplay(question || {});
  const sections = validRichSections(question?.richContent ?? question?.rich_content);
  if (!sections) return fallback;

  const structuredOptions = (Array.isArray(sections.options) ? sections.options : [])
    .map((option, index) => ({
      label: normalizeOptionLabel(option?.label, index),
      content: structuredDocToHtml(option?.content),
    }))
    .filter(option => option.content);
  const subQuestions = (Array.isArray(sections.subQuestions) ? sections.subQuestions : [])
    .map((subQuestion, index) => ({
      label: String(subQuestion?.label || `(${index + 1})`),
      content: structuredDocToHtml(subQuestion?.content),
      answer: structuredDocToHtml(subQuestion?.answer),
    }))
    .filter(subQuestion => subQuestion.label || subQuestion.content || subQuestion.answer);

  return {
    stem: structuredDocToHtml(sections.stem) || fallback.stem,
    options: structuredOptions.length ? splitPackedOptions(structuredOptions) : fallback.options,
    subQuestions,
    answer: structuredDocToHtml(sections.answer) || fallback.answer,
    explanation: structuredDocToHtml(sections.analysis) || fallback.explanation,
    structured: true,
  };
}

function questionTypeLabel(type) {
  const value = String(type || '').trim();
  /** @type {Array<[string, string[]]>} */
  const groups = [
    ['\u5355\u9009\u9898', ['single', 'single-choice', '\u9009\u62e9\u9898', '\u5355\u9009']],
    ['\u591a\u9009\u9898', ['multi', 'multiple', 'multiple-choice', '\u591a\u9009']],
    ['\u5224\u65ad\u9898', ['judge', 'true-false', '\u5224\u65ad']],
    ['\u5b9e\u9a8c\u9898', ['experiment', '\u5b9e\u9a8c']],
    ['\u89e3\u7b54\u9898', ['calculation', 'problem', 'fill', 'fill-blank', 'short', 'drawing', 'essay', '\u586b\u7a7a\u9898', '\u7b80\u7b54\u9898', '\u4f5c\u56fe\u9898', '\u8ba1\u7b97\u9898', '\u95ee\u7b54\u9898']],
  ];
  const key = value.toLowerCase().replace(/[\s_]+/g, '-');
  return groups.find(([label, aliases]) => label === value || aliases.includes(key))?.[0] || '\u5176\u4ed6\u9898\u578b';
}

// Both owner views render this as plain text. A lecture's human-readable
// number is local to that edition, never a question identifier.
function lecturePlacementLabel(placement) {
  if (typeof placement?.lecture !== 'string') return '';
  const { lecture, kind, number, group } = placement;
  const title = lecture.trim();
  if (!title || !Number.isSafeInteger(group) || group < 1) return '';
  let position;
  if (kind === 'unindexed' && number === null) position = '未编号';
  else if ((kind === 'example' || kind === 'exercise') && Number.isSafeInteger(number) && number > 0) {
    position = (kind === 'example' ? '例题' : '练习') + '第' + number + '题';
  } else return '';
  return [title, group > 1 ? '第' + group + '组' : '', position].filter(Boolean).join(' · ');
}

module.exports = {
  lecturePlacementLabel,
  questionTypeLabel,
  classifyOptionLength,
  columnsForOptions,
  createQuestionDisplay,
  hasQuestionAnswerContent,
  normalizeOptionLabel,
  normalizeOptions,
  renderLatex,
  resolveQuestionAssetRefs,
  renderLegacyRichText,
  structuredDocToHtml,
};
