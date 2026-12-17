import { $, node, api, categories, fillChips } from '/shared.js';
let dishes = [], selected = '', busy = false, connected = false;
let history = [];
try { const saved = JSON.parse(localStorage.getItem('meal-history') || '[]'); if (Array.isArray(saved)) history = saved.filter(x => x && typeof x.name === 'string' && typeof x.category === 'string').slice(0, 5); } catch {}
function saveHistory() { try { localStorage.setItem('meal-history', JSON.stringify(history)); } catch {} }
function renderHistory() {
  $('#history-section').hidden = history.length === 0;
  $('#history-list').replaceChildren(...history.map((dish, i) => { const item = node('div', 'history-item'); item.append(node('span', 'history-dot', i === 0 ? '✦' : '·'), node('strong', '', dish.name), node('span', 'subtle', dish.category)); return item; }));
}
function renderMenu() {
  const enabled = dishes.filter(d => d.enabled);
  if (selected && !categories(enabled).includes(selected)) selected = '';
  fillChips($('#mobile-categories'), categories(enabled), selected, value => { if (!busy) { selected = value; renderMenu(); } });
  const count = enabled.filter(d => !selected || d.category === selected).length;
  $('#pool-note').textContent = count ? `从 ${count} 道${selected || '美味'}中，随机选出一道` : '菜单还没有可选菜品，请在电脑端添加或开启菜品';
  $('#pick-button').disabled = busy || !count || !connected;
  if (!busy) $('#pick-label').textContent = !connected ? '暂时无法连接' : count ? '帮我选一道' : '等待菜品加入';
  document.querySelectorAll('#mobile-categories button').forEach(button => button.disabled = busy);
}
async function loadMenu() {
  try { const result = await api('/api/dishes'); dishes = result.dishes; connected = true; $('#mobile-error').hidden = true; $('#retry-menu').hidden = true; }
  catch (error) { connected = false; $('#mobile-error').textContent = error.message; $('#mobile-error').hidden = false; $('#retry-menu').hidden = false; }
  renderMenu();
}
$('#pick-button').addEventListener('click', async () => {
  if (busy) return;
  busy = true; $('#mobile-error').hidden = true; $('#pick-label').textContent = '美味挑选中…'; $('#result-caption').textContent = '让我想一想'; renderMenu();
  const pool = dishes.filter(d => d.enabled && (!selected || selected === d.category));
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let index = 0;
  const ticker = !reduceMotion && pool.length ? setInterval(() => { $('#result-name').textContent = pool[index++ % pool.length].name; }, 85) : null;
  $('.picker-card').classList.add('picking');
  try {
    const [result] = await Promise.all([api('/api/pick', { method: 'POST', body: JSON.stringify({ category: selected }) }), new Promise(resolve => setTimeout(resolve, reduceMotion ? 0 : 950))]);
    clearInterval(ticker);
    $('#result-caption').textContent = '今天就吃这道'; $('#result-name').textContent = result.dish.name; $('#result-note').textContent = `${result.dish.category} · 好好享受这一餐`;
    history.unshift({ name: result.dish.name, category: result.dish.category }); history = history.slice(0, 5); saveHistory(); renderHistory();
  } catch (error) {
    clearInterval(ticker); $('#result-caption').textContent = '稍等一下'; $('#result-name').textContent = '这次没选成'; $('#result-note').textContent = '刷新菜单后再试一次'; $('#mobile-error').textContent = error.message; $('#mobile-error').hidden = false; $('#retry-menu').hidden = false;
  } finally { clearInterval(ticker); busy = false; $('.picker-card').classList.remove('picking'); renderMenu(); }
});
$('#clear-history').addEventListener('click', () => { history = []; saveHistory(); renderHistory(); });
$('#retry-menu').addEventListener('click', loadMenu);
document.addEventListener('visibilitychange', () => { if (!document.hidden && !busy) loadMenu(); });
setInterval(() => { if (!document.hidden && !busy) loadMenu(); }, 15000);
renderHistory(); loadMenu();
