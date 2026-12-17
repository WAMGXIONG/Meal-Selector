import { $, node, api, categories, fillChips } from '/shared.js';
let dishes = [], selected = '', toastTimer, mutationBusy = false, qrObjectUrl;
function toast(message) { clearTimeout(toastTimer); $('#toast').textContent = message; $('#toast').hidden = false; toastTimer = setTimeout(() => $('#toast').hidden = true, 3200); }
function showError(message) { $('#admin-error').textContent = message; $('#admin-error').hidden = !message; }
function render() {
  const values = categories(dishes);
  $('#stat-total').textContent = dishes.length; $('#stat-enabled').textContent = dishes.filter(d => d.enabled).length; $('#stat-categories').textContent = values.length; $('#dish-count').textContent = dishes.length;
  $('#category-options').replaceChildren(...values.map(value => { const option = node('option'); option.value = value; return option; }));
  if (selected && !values.includes(selected)) selected = '';
  fillChips($('#admin-categories'), values, selected, value => { selected = value; render(); });
  const search = $('#search').value.trim().toLocaleLowerCase();
  const filtered = dishes.filter(d => (!selected || d.category === selected) && `${d.name} ${d.category}`.toLocaleLowerCase().includes(search));
  $('#dish-list').replaceChildren();
  if (!filtered.length) $('#dish-list').append(node('div', 'empty-state', dishes.length ? '没有找到这道菜，换个关键词试试。' : '菜单还是空的，把第一道喜欢的菜加进来吧。'));
  for (const dish of filtered) {
    const row = node('div', `dish-row${dish.enabled ? '' : ' muted-row'}`);
    const info = node('div', 'dish-info'); const avatar = node('span', 'dish-avatar', dish.name.slice(0, 1)); const text = node('div'); text.append(node('strong', '', dish.name), node('span', 'dish-category', dish.category)); info.append(avatar, text);
    const toggle = node('button', 'toggle'); toggle.type = 'button'; toggle.setAttribute('role', 'switch'); toggle.setAttribute('aria-checked', String(dish.enabled)); toggle.setAttribute('aria-label', `${dish.name}参与随机选择`); toggle.disabled = mutationBusy; toggle.append(node('span'));
    toggle.addEventListener('click', () => mutate(`/api/dishes/${encodeURIComponent(dish.id)}`, 'PATCH', { enabled: !dish.enabled }, dish.enabled ? '已暂停参与抽选' : '已加入随机抽选'));
    const actions = node('div', 'row-actions'); const edit = node('button', 'text-button', '编辑'); edit.type = 'button'; edit.setAttribute('aria-label', `编辑${dish.name}`); edit.disabled = mutationBusy;
    edit.addEventListener('click', () => { $('#edit-id').value = dish.id; $('#edit-name').value = dish.name; $('#edit-category').value = dish.category; $('#edit-dialog').showModal(); });
    const remove = node('button', 'text-button delete-button', '移除'); remove.type = 'button'; remove.disabled = mutationBusy; remove.setAttribute('aria-label', `移除${dish.name}`); remove.addEventListener('click', () => { $('#delete-id').value = dish.id; $('#delete-description').textContent = `“${dish.name}”将从菜单中移除，之后可以重新添加。`; $('#delete-dialog').showModal(); }); actions.append(edit, remove); row.append(info, toggle, actions); $('#dish-list').append(row);
  }
  $('#list-summary').textContent = `显示 ${filtered.length} / ${dishes.length} 道菜品`;
}
async function mutate(path, method, data, message) {
  if (mutationBusy) return false;
  mutationBusy = true; showError(''); render();
  document.querySelectorAll('form button[type="submit"]').forEach(button => button.disabled = true);
  try { const result = await api(path, { method, body: data ? JSON.stringify(data) : undefined }); dishes = result.dishes; toast(typeof message === 'function' ? message(result) : message); return true; }
  catch (error) { showError(error.message); toast(error.message); return false; }
  finally { mutationBusy = false; document.querySelectorAll('form button[type="submit"]').forEach(button => button.disabled = false); render(); }
}
$('#add-form').addEventListener('submit', async event => {
  event.preventDefault(); const names = $('#dish-names').value.split(/[\n\r,，、;；]+/).map(value => value.trim()).filter(Boolean);
  if (!names.length) { showError('请先输入至少一个菜品名称。'); return; }
  const ok = await mutate('/api/dishes', 'POST', { names, category: $('#dish-category').value.trim() || '未分类' }, result => result.added ? `已加入 ${result.added} 道菜品` : '这些菜已经在菜单里了');
  if (ok) { $('#dish-names').value = ''; $('#dish-names').focus(); }
});
$('#search').addEventListener('input', render);
for (const id of ['#close-edit', '#cancel-edit']) $(id).addEventListener('click', () => $('#edit-dialog').close());
$('#cancel-delete').addEventListener('click', () => $('#delete-dialog').close());
$('#edit-form').addEventListener('submit', async event => { event.preventDefault(); if (await mutate(`/api/dishes/${encodeURIComponent($('#edit-id').value)}`, 'PATCH', { name: $('#edit-name').value.trim(), category: $('#edit-category').value.trim() }, '菜品已保存')) $('#edit-dialog').close(); });
$('#delete-form').addEventListener('submit', async event => { event.preventDefault(); if (await mutate(`/api/dishes/${encodeURIComponent($('#delete-id').value)}`, 'DELETE', null, '菜品已移除')) $('#delete-dialog').close(); });
let qrSequence = 0;
async function updateQr() {
  const sequence = ++qrSequence; const url = $('#network-select').value; $('#phone-url').value = url; $('#qr-image').hidden = true; $('#qr-placeholder').hidden = false; $('#qr-placeholder').textContent = '正在生成二维码…';
  if (!url) { $('#qr-placeholder').textContent = '暂未找到局域网地址，请先连接 Wi‑Fi 或有线网络，再刷新二维码。'; return; }
  try {
    const response = await fetch(`/api/qr?url=${encodeURIComponent(url)}`);
    if (!response.ok) throw new Error('二维码生成失败，请刷新重试'); const blob = await response.blob(); if (sequence !== qrSequence) return;
    if (qrObjectUrl) URL.revokeObjectURL(qrObjectUrl); qrObjectUrl = URL.createObjectURL(blob); $('#qr-image').src = qrObjectUrl; $('#qr-image').hidden = false; $('#qr-placeholder').hidden = true;
  } catch (error) { if (sequence === qrSequence) $('#qr-placeholder').textContent = error.message; }
}
async function loadNetwork() {
  $('#refresh-network').disabled = true;
  try { const result = await api('/api/network'); const previous = $('#network-select').value; $('#network-select').replaceChildren(...result.urls.map(item => { const option = node('option', '', item.name); option.value = item.url; return option; })); if (result.urls.some(item => item.url === previous)) $('#network-select').value = previous; $('#network-controls').hidden = !result.urls.length; await updateQr(); }
  catch (error) { $('#qr-image').hidden = true; $('#qr-placeholder').hidden = false; $('#qr-placeholder').textContent = error.message; }
  finally { $('#refresh-network').disabled = false; }
}
$('#network-select').addEventListener('change', updateQr); $('#refresh-network').addEventListener('click', loadNetwork);
$('#copy-url').addEventListener('click', async () => { const value = $('#phone-url').value; if (!value) return; try { await navigator.clipboard.writeText(value); toast('访问链接已复制'); } catch { $('#phone-url').select(); toast('请按 Ctrl+C 复制选中的链接'); } });
async function init() {
  try { await api('/api/admin/session'); const result = await api('/api/dishes'); dishes = result.dishes; render(); await loadNetwork(); }
  catch (error) { showError(error.message); $('#dish-list').replaceChildren(node('div', 'empty-state', '菜单加载失败，请确认服务运行后刷新页面。')); }
}
init();
