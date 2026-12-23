import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateDashboard, newDataset, reassignLegacyJointAssets, shiftMonths, todayInSeoul, validateDataset } from '../src/model.js';
import { createProtection, exportDataset, importDataset, unlockProtection } from '../src/file.js';

function example() {
  const data = newDataset();
  data.assets.push(
    { id: 'deposit', name: '정기예금', ownerId: 'gayeong', categoryId: 'savings' },
    { id: 'emergency', name: '비상금 통장', ownerId: 'gayeong', categoryId: 'emergency' },
    { id: 'irp', name: '퇴직연금', ownerId: 'seongmin', categoryId: 'irp' },
  );
  data.snapshots.push(
    { assetId: 'deposit', asOfDate: '2025-01-01', amountKrw: 1_000_000 },
    { assetId: 'emergency', asOfDate: '2025-01-15', amountKrw: 500_000 },
    { assetId: 'irp', asOfDate: '2025-02-01', amountKrw: 300_000 },
  );
  return data;
}

test('aggregates carried-forward balances and adds both owners in the household view', () => {
  const data = example();
  const to = '2025-02-01';
  const result = calculateDashboard(data, { to });
  assert.deepEqual(result.points.map(item => item.total), [1_000_000, 1_500_000, 1_800_000]);
  assert.deepEqual(result.points.map(item => item.count), [1, 2, 3]);
  assert.deepEqual(result.breakdown, { savings: 1_000_000, investment: 300_000, emergency: 500_000 });
  assert.equal(result.change, 800_000);
  assert.equal(result.rate, 0.8);

  for (const [owner, total] of [['gayeong', 1_500_000], ['seongmin', 300_000]]) {
    assert.equal(calculateDashboard(data, { owner, to }).last.total, total);
  }
  assert.equal(calculateDashboard(data, { categoryIds: ['irp'], to }).last.total, 300_000);
});

test('combines selected assets or categories and intersects the filter groups', () => {
  const data = example();
  const to = '2025-02-01';
  const selected = calculateDashboard(data, { assetIds: ['deposit', 'irp', 'irp'], to });
  assert.equal(selected.last.total, 1_300_000);
  assert.equal(selected.assetCount, 2);
  assert.deepEqual(selected.points.map(point => point.date), ['2025-01-01', '2025-02-01']);
  assert.deepEqual(selected.breakdown, { savings: 1_000_000, investment: 300_000, emergency: 0 });

  const categories = calculateDashboard(data, { categoryIds: ['emergency', 'irp'], to });
  assert.equal(categories.last.total, 800_000);
  const intersected = calculateDashboard(data, {
    owner: 'gayeong', categoryIds: ['savings', 'irp'], assetIds: ['deposit', 'emergency', 'irp'], to,
  });
  assert.equal(intersected.last.total, 1_000_000);
  assert.equal(intersected.assetCount, 1);
  assert.equal(calculateDashboard(data, { owner: 'seongmin', assetIds: ['deposit'], to }).last.total, null);
});

test('uses pre-period balances and separates missing data from a confirmed zero', () => {
  const data = example();
  data.snapshots[1].amountKrw = 0;
  const carry = calculateDashboard(data, { from: '2025-01-10', to: '2025-01-12' });
  assert.equal(carry.first.total, 1_000_000);
  assert.equal(carry.change, 0);
  assert.equal(carry.rate, 0);
  const missing = calculateDashboard(data, { assetIds: ['emergency'], from: '2025-01-01', to: '2025-01-16' });
  assert.equal(missing.first.total, null);
  assert.equal(missing.last.total, 0);
  assert.equal(missing.change, null);
  const startAtZero = calculateDashboard(data, { assetIds: ['emergency'], from: '2025-01-15', to: '2025-01-16' });
  assert.equal(startAtZero.change, 0);
  assert.equal(startAtZero.rate, null);
});

test('computes declines using the starting balance of each selected period', () => {
  const data = example();
  data.snapshots.push({ assetId: 'deposit', asOfDate: '2025-02-02', amountKrw: 800_000 });
  const result = calculateDashboard(data, { assetIds: ['deposit'], from: '2025-01-15', to: '2025-02-02' });
  assert.equal(result.change, -200_000);
  assert.equal(result.rate, -0.2);
});

test('older edits and removals change following days up to the next asset record', () => {
  const data = example();
  const to = '2025-02-02';
  data.snapshots[1].amountKrw = 600_000;
  assert.equal(calculateDashboard(data, { to }).last.total, 1_900_000);
  data.snapshots.push({ assetId: 'emergency', asOfDate: to, amountKrw: 0 });
  assert.equal(calculateDashboard(data, { to }).last.total, 1_300_000);
  data.snapshots.pop();
  assert.equal(calculateDashboard(data, { to }).last.total, 1_900_000);
});

test('validates custom categories, duplicate dates, future records and aggregate limits', () => {
  const data = example();
  data.categories.push({ id: 'bonds', name: '채권', group: 'investment' });
  data.assets[2].categoryId = 'bonds';
  validateDataset(data, '2025-02-01');
  assert.equal(calculateDashboard(data, { categoryIds: ['bonds'], to: '2025-02-01' }).breakdown.investment, 300_000);
  data.snapshots.push({ ...data.snapshots[0] });
  assert.throws(() => validateDataset(data), /중복/);
  data.snapshots.pop();
  assert.throws(() => validateDataset(data, '2025-01-31'), /날짜/);
  data.snapshots[0].amountKrw = Number.MAX_SAFE_INTEGER;
  assert.throws(() => validateDataset(data), /합계를/);
});

test('handles month ends and the Seoul calendar independently of host timezone', () => {
  assert.equal(shiftMonths('2025-03-31', -1), '2025-02-28');
  assert.equal(shiftMonths('2024-03-31', -1), '2024-02-29');
  assert.equal(todayInSeoul(new Date('2025-12-31T15:00:00Z')), '2026-01-01');
});

test('opens legacy files and preserves history when assigning an owner to old shared assets', async () => {
  const legacy = example();
  legacy.assets[1].ownerId = 'joint';
  assert.throws(() => validateDataset(legacy), /자산 항목/);
  assert.throws(() => reassignLegacyJointAssets(legacy, new Map()), /소유자/);
  const password = 'legacy test password';
  const { key, protection } = await createProtection(password);
  const file = new Blob([await exportDataset(legacy, key, protection)]);
  const opened = await importDataset(file, password);
  const updated = reassignLegacyJointAssets(opened.data, new Map([['emergency', 'seongmin']]));
  assert.equal(opened.data.assets[1].ownerId, 'joint');
  assert.equal(updated.assets[1].ownerId, 'seongmin');
  assert.deepEqual(updated.snapshots, legacy.snapshots);
  assert.equal(calculateDashboard(updated, { to: '2025-02-01' }).last.total, 1_800_000);
  assert.equal(calculateDashboard(updated, { owner: 'seongmin', to: '2025-02-01' }).last.total, 800_000);
});

test('exports authenticated files and requires the same password to open and edit', async () => {
  const data = example();
  const password = 'sample test password';
  const { key, protection } = await createProtection(password);
  const first = await exportDataset(data, key, protection);
  const second = await exportDataset(data, key, protection);
  assert.notEqual(JSON.parse(first).iv, JSON.parse(second).iv);
  assert.doesNotMatch(first, /정기예금|amountKrw|sample test password/);

  const file = new Blob([first]);
  const opened = await importDataset(file, password);
  assert.deepEqual(opened.data, data);
  const withExtraFields = new Blob([JSON.stringify({ ...JSON.parse(first), extra: 'private notes' })]);
  const normalized = await importDataset(withExtraFields, password);
  assert.equal(normalized.encrypted, first);
  await assert.rejects(importDataset(file, 'wrong'), /비밀번호/);
  await assert.rejects(unlockProtection('wrong', opened.protection), /비밀번호/);
  const editKey = await unlockProtection(password, opened.protection);
  const edited = { ...opened.data, revision: 1 };
  const third = await exportDataset(edited, editKey, opened.protection);
  assert.deepEqual((await importDataset(new Blob([third]), password)).data, edited);

  const damaged = JSON.parse(first);
  damaged.ciphertext = (damaged.ciphertext[0] === 'A' ? 'B' : 'A') + damaged.ciphertext.slice(1);
  await assert.rejects(importDataset(new Blob([JSON.stringify(damaged)]), password), /손상/);
});
