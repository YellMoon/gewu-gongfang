'use strict';

/**
 * 生成 KaTeX 宏定义字符串，可用于 \gdef。
 * 例如在 KaTeX options.macros 中使用。
 */
const PHYSICS_KATEX_GLOBAL_MACROS = {
  // 向量
  '\\vect': '\\boldsymbol{#1}',
  // 微分符号（正体 d）
  '\\dd': '\\,\\mathrm{d}',
  '\\DD': '\\mathrm{d}',
  // 偏微分
  '\\pp': '\\partial',
  // 自然常数（正体）
  '\\eu': '\\mathrm{e}',
  // 虚数单位（正体）
  '\\iu': '\\mathrm{i}',
  // 常见复合单位
  '\\unitms': '\\mathrm{m \\cdot s^{-1}}',
  '\\unitkmh': '\\mathrm{km \\cdot h^{-1}}',
  '\\unitNs': '\\mathrm{N \\cdot s}',
  '\\unitJkg': '\\mathrm{J \\cdot kg^{-1}}',
  '\\unitWmK': '\\mathrm{W \\cdot m^{-1} \\cdot K^{-1}}',
  // 增量（正体 Δ）
  '\\Dl': '\\mathrm{\\Delta}',
  // 平均值
  '\\avg': '\\overline{#1}',
};

/**
 * 为 KaTeX renderToString 生成带物理学科全局宏的 options。
 */
function createKaTeXPhysicsOptions(displayMode) {
  return {
    displayMode,
    throwOnError: false,
    strict: false,
    output: 'html',
    // Keep ordinary fraction terms at the surrounding formula size. KaTeX's
    // native display fraction recalculates the rule and vertical clearances
    // while displayMode still controls whether the formula owns a whole row.
    // Word also supplies narrow unit spacing as a literal THIN SPACE.
    // KaTeX lacks glyph metrics for it, so use its native thin math space.
    macros: { ...PHYSICS_KATEX_GLOBAL_MACROS, '\\frac': '\\dfrac', '\u2009': '\\,' },
  };
}

// KaTeX typesets \frown as a fixed-width relation, even above a long arc.
// Only decorate the upper mark. Keep the original formula for edits and export.
function decorateQuestionArcs(latex, doc) {
  if (!/\\overset\s*\{\s*\\frown\s*\}/.test(latex)) return;
  doc.querySelectorAll('.op-limits > .vlist-t > .vlist-r > .vlist > span:last-child').forEach(mark => {
    if (mark.textContent === '⌢' && mark.querySelector(':scope > .sizing')) {
      mark.classList.add('question-arc-mark');
    }
  });
}

function stretchQuestionArcs(latex, html, Parser = globalThis.DOMParser) {
  if (!html.includes('⌢') || !Parser) return html;
  const doc = new Parser().parseFromString(html, 'text/html');
  decorateQuestionArcs(latex, doc);
  return doc.body.innerHTML;
}

// Use only trusted renderer output here, never imported HTML. Even the
// KaTeX DOM renderer emits inline style attributes for some SVGs (e.g. vec).
// Preserve its geometry through the CSSOM with style-src 'self'.
function renderQuestionMath(katex, target, latex, displayMode = false) {
  const markup = katex.renderToString(latex, { ...createKaTeXPhysicsOptions(displayMode), trust: false });
  const template = target.ownerDocument.createElement('template');
  template.innerHTML = markup.replace(/ style="/g, ' data-katex-style="');
  for (const element of template.content.querySelectorAll('[data-katex-style]')) {
    element.style.cssText = element.getAttribute('data-katex-style');
    element.removeAttribute('data-katex-style');
  }
  decorateQuestionArcs(latex, template.content);
  target.replaceChildren(template.content);
  target.classList.toggle('katex-invalid', !!target.querySelector('.katex-error'));
}

module.exports = { PHYSICS_KATEX_GLOBAL_MACROS, createKaTeXPhysicsOptions, decorateQuestionArcs, stretchQuestionArcs, renderQuestionMath };
