import {
  calculateDashboard, cleanName, formatAmount, groups, newDataset, owners, shiftMonths,
  reassignLegacyJointAssets, todayInSeoul, validateDataset, validateSnapshot,
} from './model.js';
import { createProtection, exportDataset, importDataset, unlockProtection } from './file.js';
import { createTrendChart } from './chart.js';
import { sampleDataset } from './sample.js';
import { readBackup, readLegacyBackup, writeBackup } from './storage.js';

const byId = id => document.getElementById(id);
const filters = byId('filters');
const categoryPicker = byId('category-picker');
const assetPicker = byId('asset-picker');
const pickers = [categoryPicker, assetPicker];
const dialog = byId('dialog');
const dialogForm = byId('dialog-form');
const historyAsset = byId('history-asset');
const renderChart = createTrendChart(byId('trend-chart'), byId('chart-tooltip'));
const demo = sampleDataset();
const pages = { dashboard: '자산 개요', records: '기록 관리', files: '파일 관리' };
const groupColors = { savings: '#47a38a', investment: '#507bb0', emergency: '#d9954e' };
const dayLabel = new Intl.DateTimeFormat('ko-KR', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });
const percent = new Intl.NumberFormat('ko-KR', { style: 'percent', maximumFractionDigits: 1 });
const signedPercent = new Intl.NumberFormat('ko-KR', { style: 'percent', maximumFractionDigits: 2, signDisplay: 'exceptZero' });
const presets = { 3: '최근 3개월', 12: '최근 1년', all: '전체 기간' };
const savedDate = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Seoul' });

let data = demo;
let protection = null;
let key = null;
let lastExport = '';
let busy = false;
let dialogSubmit;
let afterUnlock;
let currentPage;
let localCopy = null;
let hasLegacyBackup = false;
let activeStamp = null;
let backupReadError = false;

function safe(text) {
  return String(text).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}

function option(value, label, selected) {
  return `<option value="${safe(value)}"${value === selected ? ' selected' : ''}>${safe(label)}</option>`;
}

function dateLabel(date) {
  return date ? dayLabel.format(new Date(`${date}T00:00:00Z`)) : '기록 없음';
}

function signedAmount(amount) {
  return amount == null ? '—' : `${amount > 0 ? '+' : ''}${formatAmount(amount)}`;
}

function rateDisplay(rate) {
  if (rate == null) return '<span class="rate neutral" aria-label="증감률 계산할 수 없음">—</span>';
  const direction = rate > 0 ? 'up' : rate < 0 ? 'down' : 'neutral';
  const arrow = direction === 'up' ? '▲' : direction === 'down' ? '▼' : '';
  const label = rate !== 0 && Math.abs(rate) < 0.00005
    ? `0.01% 미만 ${rate > 0 ? '상승' : '하락'}` : signedPercent.format(rate);
  return `<span class="rate ${direction}">${arrow ? `<span aria-hidden="true">${arrow}</span>` : ''}${label}</span>`;
}

function changeDetail({ first, change }) {
  if (first.total == null) return '시작일 기록 없음';
  return first.total === 0 ? `${signedAmount(change)} · 시작 금액 0원` : signedAmount(change);
}

function setNotice(message = '', isError = false) {
  const notice = byId('notice');
  notice.textContent = message;
  notice.hidden = !message;
  notice.classList.toggle('error', isError);
}

function showPage() {
  const hash = window.location.hash.slice(1);
  const page = Object.hasOwn(pages, hash) ? hash : 'dashboard';
  for (const id of Object.keys(pages)) byId(id).hidden = id !== page;
  for (const link of document.querySelectorAll('[data-page]')) {
    if (link.dataset.page === page) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  byId('breadcrumb').textContent = pages[page];
  document.title = `우리 집 자산 · ${pages[page]}`;
  if (currentPage && currentPage !== page) window.scrollTo(0, 0);
  currentPage = page;
  if (page === 'dashboard') renderDashboard();
}

function renderSession() {
  const session = byId('session');
  session.textContent = data === demo ? '예시 데이터' : key ? '편집 모드' : '조회 모드';
  session.dataset.mode = data === demo ? 'demo' : key ? 'edit' : 'read';
  const action = byId('top-action');
  action.dataset.action = data === demo ? (localCopy ? 'restore' : hasLegacyBackup ? 'legacy-import' : 'new') : key ? 'save' : 'unlock';
  action.textContent = data === demo ? (localCopy ? '로컬 저장본 열기' : hasLegacyBackup ? '이전 기록 가져오기' : '새 파일 만들기') : key ? '백업 다운로드' : '편집 잠금 풀기';
}

function dashboardRange() {
  const today = todayInSeoul();
  const { period, from, to } = filters.elements;
  const custom = period.value === 'custom';
  byId('custom-range').hidden = !custom;
  from.max = today;
  to.max = today;
  from.required = custom;
  to.required = custom;
  if (custom && (!from.validity.valid || !to.validity.valid || from.value > to.value)) {
    byId('range-error').textContent = '오늘 이전의 올바른 시작일과 종료일을 선택해 주세요.';
    return null;
  }
  byId('range-error').textContent = '';
  return {
    from: custom ? from.value : period.value === 'all' ? '' : shiftMonths(today, -Number(period.value)),
    to: custom ? to.value : today,
  };
}

function selectedIds(picker) {
  return Array.from(picker.querySelectorAll('input:checked'), input => input.value);
}

function renderDashboard() {
  const categoryIds = selectedIds(categoryPicker);
  const assetIds = selectedIds(assetPicker);
  byId('category-caption').textContent = categoryIds.length ? `종류 ${categoryIds.length}개 선택` : '전체 종류';
  byId('asset-caption').textContent = assetIds.length ? `자산 ${assetIds.length}개 선택` : '전체 자산';
  const sumLabel = categoryIds.length || assetIds.length ? '선택 자산 합계' : '총자산';
  const range = dashboardRange();
  if (!range) return;
  const selection = { owner: filters.elements.owner.value, categoryIds, assetIds };
  const result = calculateDashboard(data, { ...range, ...selection });
  const { first, last, breakdown, rate, lastRecord, assetCount } = result;
  byId('summary').innerHTML = `
    <article class="summary-card total-card">
      <div class="summary-label"><span class="summary-icon total-icon" aria-hidden="true">◈</span>${sumLabel}</div>
      <strong class="summary-value">${formatAmount(last.total)}</strong>
      <div class="total-meta"><span>기간 증감</span>${rateDisplay(rate)}<b>${changeDetail(result)}</b></div>
      <small>${first.date} ~ ${last.date}</small>
    </article>
    ${Object.entries(groups).map(([id, name], index) => `
      <article class="summary-card" data-group="${id}">
        <div class="summary-label"><span class="summary-icon" aria-hidden="true">${['▤', '↗', '◇'][index]}</span>${name}</div>
        <strong class="summary-value">${formatAmount(last.total == null ? null : breakdown[id])}</strong>
        <small>기준 ${last.date}</small>
      </article>
    `).join('')}`;

  renderPeriods(selection, result);

  byId('trend-subtitle').textContent = lastRecord
    ? `마지막 기록 ${lastRecord} · 기록 있음 ${last.count} / 전체 ${assetCount}`
    : `기록 있음 0 / 전체 ${assetCount}`;
  byId('allocation-subtitle').textContent = `${dateLabel(last.date)} 기준`;
  byId('chart-frame').hidden = last.total == null;
  byId('trend-empty').hidden = last.total != null;
  byId('chart-details').hidden = last.total == null;
  renderChart(last.total == null ? [] : result.points);
  byId('trend-table').innerHTML = result.points.map(point => `
    <tr><td>${point.date}</td><td class="number">${formatAmount(point.total)}</td><td class="number">${point.count} / ${assetCount}</td></tr>`).join('');
  renderAllocation(last.total, breakdown, sumLabel);
}

function renderPeriods(selection, current) {
  const activePeriod = filters.elements.period.value;
  const to = todayInSeoul();
  byId('period-summary').innerHTML = Object.entries(presets).map(([period, label]) => {
    const selected = period === activePeriod;
    const result = selected ? current : calculateDashboard(data, {
      ...selection, from: period === 'all' ? '' : shiftMonths(to, -Number(period)), to,
    });
    return `<button type="button" class="period-card" aria-pressed="${selected}" data-action="period" data-id="${period}">
      <span>${label}</span>${rateDisplay(result.rate)}<small>${changeDetail(result)}</small></button>`;
  }).join('');
}

function renderAllocation(total, breakdown, sumLabel) {
  const items = Object.entries(groups).map(([id, name]) => ({
    name, id, value: breakdown[id], share: total ? breakdown[id] / total : 0,
  }));
  let position = 0;
  const stops = items.filter(item => item.share > 0).map(item => {
    const start = position;
    position += item.share * 100;
    return `${groupColors[item.id]} ${start}% ${position}%`;
  });
  byId('allocation').innerHTML = `
    <div class="donut"${stops.length ? ` style="background: conic-gradient(${stops.join(', ')})"` : ''}>
      <div><span>${sumLabel}</span><strong>${formatAmount(total)}</strong></div>
    </div>
    <div class="composition" role="list">
      ${items.map(item => `<div class="composition-row" role="listitem">
        <div class="composition-label"><span><i style="background:${groupColors[item.id]}"></i>${item.name}</span><span>${formatAmount(total == null ? null : item.value)} <small>${total ? percent.format(item.share) : '—'}</small></span></div>
        <div class="composition-track" aria-hidden="true"><span style="width:${item.share * 100}%;background:${groupColors[item.id]}"></span></div>
      </div>`).join('')}
    </div>`;
}

function renderRecords() {
  const names = new Map(data.categories.map(category => [category.id, category.name]));
  const assetsById = new Map(data.assets.map(asset => [asset.id, asset]));
  const snapshots = [...data.snapshots].sort((a, b) => b.asOfDate.localeCompare(a.asOfDate));
  const latest = new Map();
  for (const snapshot of snapshots) if (!latest.has(snapshot.assetId)) latest.set(snapshot.assetId, snapshot);

  byId('asset-list').innerHTML = data.assets.length ? `
    <div class="table-wrap"><table><thead><tr><th scope="col">자산</th><th scope="col">소유</th><th scope="col">종류</th><th scope="col">마지막 기록일</th><th scope="col" class="number">최근 금액</th></tr></thead>
    <tbody>${data.assets.map(asset => `<tr><th scope="row"><button type="button" class="text-button" data-action="select-asset" data-id="${asset.id}">${safe(asset.name)}</button></th>
      <td>${owners[asset.ownerId]}</td><td>${safe(names.get(asset.categoryId))}</td>
      <td>${latest.get(asset.id)?.asOfDate ?? '—'}</td><td class="number">${formatAmount(latest.get(asset.id)?.amountKrw)}</td></tr>`).join('')}</tbody></table></div>`
    : '<div class="empty"><strong>등록된 자산이 없어요.</strong><p>자산 추가부터 시작해 주세요.</p></div>';

  const selected = historyAsset.value;
  historyAsset.innerHTML = option('', '전체 자산', selected) + data.assets.map(asset => option(asset.id, asset.name, selected)).join('');
  const rows = snapshots.filter(record => !historyAsset.value || record.assetId === historyAsset.value);
  byId('history-count').textContent = `${rows.length.toLocaleString('ko-KR')}건`;
  byId('history').innerHTML = rows.length ? `
    <div class="table-wrap"><table><thead><tr><th scope="col">기준일</th><th scope="col">자산</th><th scope="col" class="number">금액</th>${data === demo ? '' : '<th scope="col" class="number">관리</th>'}</tr></thead>
    <tbody>${rows.map(record => `<tr><td>${record.asOfDate}</td><th scope="row">${safe(assetsById.get(record.assetId).name)}</th><td class="number">${formatAmount(record.amountKrw)}</td>
      ${data === demo ? '' : `<td class="number row-actions"><button class="text-button" type="button" data-action="edit-record" data-id="${record.assetId}" data-date="${record.asOfDate}">수정</button>
      <button class="text-button danger-text" type="button" data-action="delete-record" data-id="${record.assetId}" data-date="${record.asOfDate}">삭제</button></td>`}</tr>`).join('')}</tbody></table></div>`
    : '<div class="empty"><strong>날짜별 기록이 없어요.</strong><p>자산 기록을 추가해 잔액 추이를 확인해 보세요.</p></div>';
}

function renderFile() {
  byId('backup-status').textContent = backupReadError ? '로컬 파일 상태를 확인하지 못했어요. 앱이 실행 중인지 확인해 주세요.'
    : localCopy ? `마지막 저장 · ${savedDate.format(new Date(localCopy.savedAt))}` : '아직 로컬에 저장된 자산이 없어요.';
  document.querySelector('#files [data-action="restore"]').disabled = !localCopy;
  document.querySelector('#files [data-action="legacy-import"]').hidden = !hasLegacyBackup;
  const status = byId('file-status');
  status.textContent = data === demo ? '현재 예시 데이터를 보고 있어요.'
    : lastExport ? `다운로드를 요청한 파일 · ${lastExport}` : '이 컴퓨터의 로컬 파일에 암호화되어 저장됐어요.';
  for (const action of ['save', 'lock', 'close']) {
    document.querySelector(`#files [data-action="${action}"]`).disabled = data === demo || (action === 'lock' && !key);
  }
}

function renderFilterChoices() {
  function options(items, picker, container, label, emptyMessage) {
    const selected = new Set(selectedIds(picker));
    container.innerHTML = items.map(item => `<label><input type="checkbox" value="${item.id}"${selected.has(item.id) ? ' checked' : ''}><span>${safe(label(item))}</span></label>`).join('')
      || `<p>${emptyMessage}</p>`;
  }

  options(data.categories, categoryPicker, byId('category-options'), item => item.name, '등록된 종류가 없어요.');
  options(data.assets, assetPicker, byId('asset-options'), item => `${owners[item.ownerId]} · ${item.name}`, '등록된 자산이 없어요.');
}

function render() {
  renderFilterChoices();
  renderSession();
  renderRecords();
  renderFile();
  if (currentPage === 'dashboard') renderDashboard();
}

function clearPicker(picker) {
  for (const input of picker.querySelectorAll('input:checked')) input.checked = false;
}

function resetSelections() {
  const today = todayInSeoul();
  filters.elements.owner.value = '';
  for (const picker of pickers) {
    clearPicker(picker);
    picker.open = false;
  }
  filters.elements.period.value = 'all';
  filters.elements.from.value = shiftMonths(today, -3);
  filters.elements.to.value = today;
}

function showDialog(title, submit, fields, handler) {
  byId('dialog-title').textContent = title;
  byId('dialog-submit').textContent = submit;
  byId('dialog-fields').innerHTML = fields;
  byId('dialog-error').textContent = '';
  dialogSubmit = handler;
  if (!dialog.open) dialog.showModal();
  dialog.querySelector('input, select, #dialog-submit')?.focus();
}

function passwordField(autocomplete = 'current-password') {
  return `<label><span>비밀번호</span><input name="password" type="password" autocomplete="${autocomplete}" required maxlength="256"></label>`;
}

async function keepLocal(encrypted, expectedStamp) {
  const saved = await writeBackup(encrypted, expectedStamp);
  if (!saved) {
    localCopy = await readBackup({ metadataOnly: true });
    renderFile();
    throw new Error('로컬 저장본이 바뀌었어요. 최신 로컬 저장본을 다시 연 뒤 수정해 주세요.');
  }
  localCopy = saved;
  backupReadError = false;
  return saved;
}

function activateFile(nextData, nextProtection, nextKey, saved, message) {
  data = nextData;
  protection = nextProtection;
  key = nextKey;
  localCopy = saved;
  backupReadError = false;
  afterUnlock = null;
  lastExport = '';
  activeStamp = saved.stamp;
  resetSelections();
  historyAsset.value = '';
  setNotice(message);
  window.location.hash = 'dashboard';
  render();
}

function assignLegacyAssets(opened, legacy, expectedStamp) {
  showDialog('기존 공동 자산의 소유자 지정', '소유자 지정하고 열기', `
    <p>공동은 이제 가영과 성민의 합계예요. 기존 공동 자산마다 소유자를 선택하면 날짜별 기록이 그대로 이어져요.</p>
    ${legacy.map(asset => `<label><span>${safe(asset.name)}</span><select name="owner-${asset.id}" required>
      ${option('', '소유자를 선택하세요')}${Object.entries(owners).map(([id, name]) => option(id, name)).join('')}
    </select></label>`).join('')}
    ${passwordField()}`,
  async fields => {
    const assignments = new Map(legacy.map(asset => [asset.id, fields.get(`owner-${asset.id}`)]));
    const updated = reassignLegacyJointAssets({ ...opened.data, revision: opened.data.revision + 1 }, assignments);
    const unlocked = await unlockProtection(fields.get('password'), opened.protection);
    const encrypted = await exportDataset(updated, unlocked, opened.protection);
    const saved = await keepLocal(encrypted, expectedStamp);
    activateFile(updated, opened.protection, unlocked, saved, '소유자를 지정하고 로컬 파일에 저장했어요.');
  });
}

async function openValidatedFile(opened, saved, copy) {
  const legacy = opened.data.assets.filter(asset => asset.ownerId === 'joint');
  if (legacy.length) {
    assignLegacyAssets(opened, legacy, saved?.stamp ?? null);
    return false;
  }
  const latest = copy ? await keepLocal(opened.encrypted, saved?.stamp ?? null) : saved;
  activateFile(opened.data, opened.protection, null, latest,
    copy ? '기록을 로컬 자산 파일로 가져왔어요.' : '로컬 자산 파일을 열었어요.');
}

function startFile(create) {
  showDialog(create ? '새 로컬 파일 만들기' : '백업 파일 가져오기', create ? '파일 만들기' : '가져오기',
    create ? `<p>파일을 열고 편집할 비밀번호를 설정하세요. 이 비밀번호는 복구할 수 없어요.</p>
      ${passwordField('new-password')}
      <label><span>비밀번호 확인</span><input name="confirm" type="password" autocomplete="new-password" required maxlength="256"></label>`
      : `<label><span>암호화 파일</span><input type="file" name="file" accept=".json,application/json" required></label>${passwordField()}`,
  async fields => {
    const password = fields.get('password');
    if (create) {
      if (password !== fields.get('confirm')) throw new Error('비밀번호 확인이 일치하지 않습니다.');
      const existing = await readBackup({ metadataOnly: true });
      if (existing && !window.confirm('현재 로컬 자산 파일을 새 파일로 교체할까요?')) return false;
      const created = await createProtection(password);
      const fresh = newDataset();
      const encrypted = await exportDataset(fresh, created.key, created.protection);
      const saved = await keepLocal(encrypted, existing?.stamp ?? null);
      activateFile(fresh, created.protection, created.key, saved, '새 로컬 자산 파일을 만들었어요.');
      return;
    }

    const opened = await importDataset(fields.get('file'), password);
    const existing = await readBackup({ metadataOnly: true });
    if (existing && !window.confirm('현재 로컬 자산 파일을 선택한 백업으로 교체할까요?')) return false;
    return openValidatedFile(opened, existing, true);
  });
}

function restoreLocalFile() {
  showDialog('로컬 저장본 열기', '열기', passwordField(), async fields => {
    const backup = await readBackup();
    if (!backup) {
      localCopy = null;
      backupReadError = false;
      renderSession();
      renderFile();
      throw new Error('로컬 자산 파일이 없어요. 새 파일을 만들거나 백업을 가져와 주세요.');
    }
    const opened = await importDataset(new Blob([backup.encrypted]), fields.get('password'));
    return openValidatedFile(opened, { stamp: backup.stamp, savedAt: backup.savedAt }, false);
  });
}

function importLegacyFile() {
  showDialog('이전 브라우저 기록 가져오기', '가져오기', passwordField(), async fields => {
    const previous = await readLegacyBackup();
    if (!previous) throw new Error('이 브라우저에 예전 저장본이 없어요. 내려받은 백업 파일을 가져와 주세요.');
    const opened = await importDataset(new Blob([previous.encrypted]), fields.get('password'));
    const existing = await readBackup({ metadataOnly: true });
    if (existing && !window.confirm('현재 로컬 자산 파일을 이전 브라우저 기록으로 교체할까요?')) return false;
    return openValidatedFile(opened, existing, true);
  });
}

function editAction(action) {
  if (key) {
    action();
    return;
  }
  if (data === demo) {
    if (localCopy) {
      restoreLocalFile();
      return;
    }
    if (hasLegacyBackup) {
      importLegacyFile();
      return;
    }
    showDialog('내 자산 관리 시작', '새 파일 만들기',
      '<p>예시 화면에서는 기록을 변경할 수 없어요. 새 자산 파일을 만들거나 저장한 파일을 열어 주세요.</p><button class="button secondary" type="button" data-action="open">기존 파일 열기</button>',
      () => { startFile(true); return false; });
    return;
  }

  showDialog('편집 잠금 풀기', '잠금 풀기', passwordField(), async fields => {
    key = await unlockProtection(fields.get('password'), protection);
    setNotice('편집 모드로 전환했어요.');
    render();
    afterUnlock = action;
  });
}

async function commitData(next, message) {
  if (!key) throw new Error('편집 잠금을 먼저 풀어 주세요.');
  const updated = validateDataset({ ...next, revision: data.revision + 1 });
  const encrypted = await exportDataset(updated, key, protection);
  const saved = await keepLocal(encrypted, activeStamp);
  data = updated;
  activeStamp = saved.stamp;
  lastExport = '';
  render();
  setNotice(`${message} 로컬 파일에 저장했어요.`);
}

function addCategory() {
  showDialog('자산 종류 추가', '추가', `
    <label><span>종류 이름</span><input name="name" required maxlength="60" placeholder="예: 채권"></label>
    <label><span>요약 그룹</span><select name="group">${Object.entries(groups).map(([id, name]) => option(id, name)).join('')}</select></label>`,
  fields => {
    const name = cleanName(fields.get('name'));
    if (data.categories.some(item => item.name === name)) throw new Error('이미 등록된 종류입니다.');
    return commitData({ ...data, categories: [...data.categories, { id: crypto.randomUUID(), name, group: fields.get('group') }] }, `${name} 종류를 추가했어요.`);
  });
}

function addAsset() {
  showDialog('자산 추가', '추가', `
    <label><span>자산 이름</span><input name="name" required maxlength="60" placeholder="예: 정기예금"></label>
    <label><span>소유 구분</span><select name="owner">${Object.entries(owners).map(([id, name]) => option(id, name)).join('')}</select></label>
    <label><span>자산 종류</span><select name="category">${data.categories.map(item => option(item.id, item.name)).join('')}</select></label>
    <p>같은 잔액이 다른 자산에 이미 포함되어 있는지 확인해 주세요.</p>`,
  fields => {
    const name = cleanName(fields.get('name'));
    const asset = { id: crypto.randomUUID(), name, ownerId: fields.get('owner'), categoryId: fields.get('category') };
    return commitData({ ...data, assets: [...data.assets, asset] }, `${name} 자산을 추가했어요.`);
  });
}

function showRecord(existing) {
  if (!data.assets.length) {
    addAsset();
    return;
  }
  const today = todayInSeoul();
  const asset = existing && data.assets.find(item => item.id === existing.assetId);
  const customFields = existing
    ? `<p><strong>${safe(asset.name)}</strong> · ${existing.asOfDate}</p>`
    : `<label><span>자산</span><select name="asset">${data.assets.map(item => option(item.id, `${owners[item.ownerId]} · ${item.name}`, historyAsset.value)).join('')}</select></label>
       <label><span>기준일</span><input type="date" name="date" required value="${today}" max="${today}"></label>`;

  showDialog(existing ? '날짜별 기록 수정' : '자산 기록', existing ? '수정 저장' : '기록 추가', `
    ${customFields}<label><span>금액 (원)</span><input type="text" name="amount" inputmode="numeric" pattern="[0-9]+" required maxlength="16" value="${existing?.amountKrw ?? ''}" placeholder="0"></label>
    <p>해당 날짜의 잔액이나 원화 평가액을 입력하세요.</p>`,
  fields => {
    const snapshot = {
      assetId: existing?.assetId ?? fields.get('asset'),
      asOfDate: existing?.asOfDate ?? fields.get('date'),
      amountKrw: Number(fields.get('amount')),
    };
    validateSnapshot(snapshot);
    const match = data.snapshots.find(record => record.assetId === snapshot.assetId && record.asOfDate === snapshot.asOfDate);
    if (match && !existing) {
      showRecord(match);
      byId('dialog-error').textContent = '이미 같은 날짜의 기록이 있어요. 아래에서 기존 금액을 수정할 수 있어요.';
      return false;
    }
    const snapshots = match
      ? data.snapshots.map(record => record === match ? snapshot : record) : [...data.snapshots, snapshot];
    return commitData({ ...data, snapshots }, match ? '기록을 수정했어요.' : '자산 기록을 추가했어요.');
  });
}

function deleteRecord(record) {
  const asset = data.assets.find(item => item.id === record.assetId);
  showDialog('기록 삭제', '삭제', `<p><strong>${safe(asset.name)}</strong>의 ${record.asOfDate} 기록(${formatAmount(record.amountKrw)})을 삭제할까요?</p>`,
    () => commitData({ ...data, snapshots: data.snapshots.filter(item => item !== record) }, '기록을 삭제했어요.'));
}

async function saveFile() {
  if (!key || busy) return;
  busy = true;
  try {
    const json = await exportDataset(data, key, protection);
    const time = new Date().toISOString().replace(/[:.]/g, '-');
    const name = `우리집자산-r${data.revision}-${time}.assets.json`;
    const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
    lastExport = name;
    render();
    setNotice(`암호화 파일 다운로드를 요청했어요. 기기에 저장됐는지 확인해 주세요. (${name})`);
  } catch (error) {
    setNotice(error.message, true);
  } finally {
    busy = false;
  }
}

function closeFile() {
  data = demo;
  key = null;
  protection = null;
  lastExport = '';
  activeStamp = null;
  afterUnlock = null;
  dialogSubmit = null;
  resetSelections();
  historyAsset.value = '';
  render();
  setNotice('자산 파일을 닫았어요.');
}

dialogForm.addEventListener('submit', async event => {
  event.preventDefault();
  if (busy) return;
  busy = true;
  byId('dialog-submit').disabled = true;
  byId('dialog-error').textContent = '';
  try {
    const result = await dialogSubmit(new FormData(dialogForm));
    if (result !== false) {
      dialog.close();
      byId('dialog-fields').replaceChildren();
      const action = afterUnlock;
      afterUnlock = null;
      if (action) queueMicrotask(action);
    }
  } catch (error) {
    byId('dialog-error').textContent = error.message;
  } finally {
    busy = false;
    byId('dialog-submit').disabled = false;
  }
});

dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
dialog.addEventListener('close', () => {
  if (!dialog.open) {
    dialogSubmit = null;
    byId('dialog-fields').replaceChildren();
  }
});
document.addEventListener('click', event => {
  for (const picker of pickers) if (!picker.contains(event.target)) picker.open = false;
  const button = event.target.closest('button[data-action]');
  if (!button || busy) return;
  const { action, id, date } = button.dataset;
  const actions = {
    open: () => startFile(false),
    restore: restoreLocalFile,
    'legacy-import': importLegacyFile,
    new: () => startFile(true),
    close: closeFile,
    unlock: () => editAction(() => {}),
    lock: () => { key = null; render(); setNotice('편집을 잠갔어요.'); },
    save: () => editAction(saveFile),
    asset: () => editAction(addAsset),
    category: () => editAction(addCategory),
    record: () => editAction(() => showRecord()),
    dismiss: () => dialog.close(),
    'clear-categories': () => { clearPicker(categoryPicker); renderDashboard(); },
    'clear-assets': () => { clearPicker(assetPicker); renderDashboard(); },
    'reset-filters': () => { resetSelections(); renderDashboard(); },
    period: () => {
      filters.elements.period.value = id;
      renderDashboard();
      document.querySelector(`.period-card[data-id="${id}"]`)?.focus();
    },
    'select-asset': () => { historyAsset.value = id; renderRecords(); byId('history-title').scrollIntoView({ block: 'nearest' }); },
    'edit-record': () => editAction(() => showRecord(data.snapshots.find(item => item.assetId === id && item.asOfDate === date))),
    'delete-record': () => editAction(() => deleteRecord(data.snapshots.find(item => item.assetId === id && item.asOfDate === date))),
  };
  actions[action]?.();
});
filters.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return;
  const picker = pickers.find(item => item.open && item.contains(event.target));
  if (!picker) return;
  event.preventDefault();
  picker.open = false;
  picker.querySelector('summary').focus();
});
filters.addEventListener('change', renderDashboard);
filters.addEventListener('submit', event => event.preventDefault());
historyAsset.addEventListener('change', renderRecords);
document.querySelector('.skip-link').addEventListener('click', event => {
  event.preventDefault();
  byId('main').focus();
});
window.addEventListener('hashchange', showPage);

resetSelections();
render();
showPage();
readBackup({ metadataOnly: true }).then(backup => {
  if (!localCopy) localCopy = backup;
}, () => {
  backupReadError = !localCopy;
}).finally(() => {
  renderSession();
  renderFile();
});
readLegacyBackup().then(previous => {
  hasLegacyBackup = Boolean(previous);
  renderSession();
  renderFile();
}).catch(() => {});
