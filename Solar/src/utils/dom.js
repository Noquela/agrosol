/**
 * Utilitários de DOM e formatação compartilhados por toda a aplicação.
 */

const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/** Escapa qualquer valor antes de interpolar em innerHTML (evita XSS por endereço, link compartilhado, DXF etc.). */
export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => HTML_ESCAPES[ch]);
}

export const $ = (id) => document.getElementById(id);

export function fmtInt(n) {
  return Math.round(Number(n) || 0).toLocaleString('pt-BR');
}

export function fmtNum(n, digits = 1) {
  return (Number(n) || 0).toLocaleString('pt-BR', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

export function fmtMoney(n) {
  return (Number(n) || 0).toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL',
    maximumFractionDigits: 0,
  });
}

export function fmtMoneyShort(val) {
  const abs = Math.abs(val);
  const sign = val < 0 ? '−' : '';
  if (abs >= 1_000_000) return `${sign}R$ ${fmtNum(abs / 1_000_000, 1)} mi`;
  if (abs >= 1_000) return `${sign}R$ ${Math.round(abs / 1_000)} mil`;
  return `${sign}R$ ${Math.round(abs)}`;
}

export const prefersReducedMotion = () =>
  window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

/**
 * Anima um número dentro de um elemento (contagem suave). `format` recebe o valor atual.
 * Guarda o último valor no próprio elemento para animar a partir dele na próxima chamada.
 */
export function animateNumber(el, target, format, durationMs = 520) {
  if (!el) return;
  const to = Number(target) || 0;
  const from = Number.isFinite(el._numValue) ? el._numValue : to;
  el._numValue = to;
  cancelAnimationFrame(el._numRaf);
  if (from === to || prefersReducedMotion() || document.hidden) {
    el.textContent = format(to);
    return;
  }
  const start = performance.now();
  const tick = (now) => {
    const t = Math.min(1, (now - start) / durationMs);
    const eased = 1 - Math.pow(1 - t, 3);
    el.textContent = format(from + (to - from) * eased);
    if (t < 1) el._numRaf = requestAnimationFrame(tick);
  };
  el._numRaf = requestAnimationFrame(tick);
}
