import { onPublicPages } from './publicPreview.js?v=20261207d';

export async function techRequest(path, options = {}) {
  if (onPublicPages) {
    const { previewTech } = await import('./publicOrders.js?v=20261207d');
    return previewTech(path, options);
  }
  const response = await fetch('/api/tech/' + path, { ...options, cache: 'no-store' });
  if (!response.ok) {
    let message;
    try { message = (await response.json()).error; } catch (_) { /* static preview */ }
    const error = new Error(message || 'Рабочее место техменеджера недоступно');
    error.status = response.status;
    throw error;
  }
  return response;
}

export function techDownloadLink(link, path, name, onError) {
  link.href = '/api/tech/' + path;
  if (!onPublicPages) return;
  link.href = '#';
  link.onclick = async (event) => {
    event.preventDefault();
    try {
      const url = URL.createObjectURL(await (await techRequest(path)).blob());
      const download = document.createElement('a');
      download.href = url;
      download.download = name;
      download.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) { onError(error.message); }
  };
}

export async function techJson(path, method = 'GET', body, signal) {
  const options = { method, signal };
  if (body !== undefined) {
    options.headers = { 'Content-Type': 'application/json' };
    options.body = JSON.stringify(body);
  }
  return (await techRequest(path, options)).json();
}

export const techOrder = (id) => 'orders/' + encodeURIComponent(id);

export const TECH_STATUSES = {
  new: 'Новый', working: 'В работе', deferred: 'Отложен', done: 'Обработан',
};
