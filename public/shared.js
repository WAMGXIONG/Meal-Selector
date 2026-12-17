export const $ = (selector) => document.querySelector(selector);
export function node(tag, className, text) { const element = document.createElement(tag); if (className) element.className = className; if (text !== undefined) element.textContent = text; return element; }
export async function api(path, options = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch(path, { ...options, signal: controller.signal, headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'meal-picker', ...options.headers } });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || '操作未完成，请重试');
    return result;
  } catch (error) {
    if (error.name === 'AbortError' || error instanceof TypeError) throw new Error('连接不上电脑，请检查网络，并确认电脑上的程序仍在运行。');
    throw error;
  } finally { clearTimeout(timeout); }
}
export function categories(dishes) { return [...new Set(dishes.map(dish => dish.category))].sort((a, b) => a.localeCompare(b, 'zh-CN')); }
export function fillChips(container, values, selected, callback) {
  container.replaceChildren();
  for (const value of ['', ...values]) {
    const button = node('button', `chip${value === selected ? ' active' : ''}`, value || '全部菜品');
    button.type = 'button'; button.setAttribute('aria-pressed', String(value === selected));
    button.addEventListener('click', () => callback(value)); container.append(button);
  }
}
