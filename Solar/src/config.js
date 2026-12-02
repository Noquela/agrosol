/**
 * Configuração do site — o que muda entre o domínio oficial e cópias de demonstração.
 */

// Domínios onde o site é o oficial da AgroSol. Fora deles o site roda em "modo demonstração":
// não é indexado pelo Google e NÃO envia contatos para a planilha de leads.
export const OFFICIAL_HOSTS = ['gmcardoso09.github.io'];

export const IS_OFFICIAL_HOST = OFFICIAL_HOSTS.includes(window.location.hostname);

// Webhook Google Apps Script que grava os leads no Google Sheets (documentado em LEADS_SHEETS.md no repositório original)
export const LEADS_WEBHOOK_URL =
  'https://script.google.com/macros/s/AKfycbzAIQPw5vXTKhjB0omJ23hmI_7bTusVtARBbtCcBzkLKmbcZCr6d2ToR18S1WCz9KmEqA/exec';

export const STORAGE_KEYS = {
  nasaCache: 'agrosol_nasa_cache_v1',
  draft: 'agrosol_sim_draft_v2',
};

export const SITE_TITLE = 'AgroSol Engenharia';
