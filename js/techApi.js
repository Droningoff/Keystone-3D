export async function techRequest(path, options = {}) {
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

export async function techJson(path, method = 'GET', body) {
  const options = { method };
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
