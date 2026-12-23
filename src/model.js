export const owners = { gayeong: '가영', seongmin: '성민' };
export const groups = { savings: '저축', investment: '투자', emergency: '비상금' };

const initialCategories = [
  { id: 'savings', name: '저축', group: 'savings' },
  { id: 'emergency', name: '비상금', group: 'emergency' },
  { id: 'stocks', name: '개별주식', group: 'investment' },
  { id: 'pension', name: '연금저축', group: 'investment' },
  { id: 'irp', name: 'IRP', group: 'investment' },
];

const dateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
});
const amountFormatter = new Intl.NumberFormat('ko-KR');
const maxLabel = 60;

export function todayInSeoul(now = new Date()) {
  const parts = Object.fromEntries(dateFormatter.formatToParts(now).map(({ type, value }) => [type, value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function shiftMonths(date, delta) {
  const [year, month, day] = date.split('-').map(Number);
  const end = new Date(Date.UTC(year, month + delta, 0)).getUTCDate();
  return new Date(Date.UTC(year, month - 1 + delta, Math.min(day, end))).toISOString().slice(0, 10);
}

export function formatAmount(amount) {
  return amount == null ? '—' : `${amountFormatter.format(amount)}원`;
}

export function cleanName(value) {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name || name.length > maxLabel) throw new Error('이름을 1~60자로 입력해 주세요.');
  return name;
}

export function newDataset(datasetId = crypto.randomUUID()) {
  return {
    schemaVersion: 1,
    datasetId,
    revision: 0,
    categories: initialCategories.map(category => ({ ...category })),
    assets: [],
    snapshots: [],
  };
}

function validId(id) {
  return typeof id === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(id);
}

function validDate(date, today) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date < '0001-01-01' || date > today) return false;
  const parsed = Date.parse(`${date}T00:00:00Z`);
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === date;
}

function validName(name) {
  return typeof name === 'string' && name === name.trim() && name.length > 0 && name.length <= maxLabel;
}

export function validateSnapshot(snapshot, today = todayInSeoul()) {
  if (!validDate(snapshot.asOfDate, today)) throw new Error('오늘 또는 과거의 유효한 날짜를 입력해 주세요.');
  if (!Number.isSafeInteger(snapshot.amountKrw) || snapshot.amountKrw < 0) {
    throw new Error('금액을 0원 이상인 원화 정수로 입력해 주세요.');
  }
}

export function validateDataset(data, today = todayInSeoul(), { allowLegacyJoint = false } = {}) {
  if (data?.schemaVersion !== 1) throw new Error('지원하지 않는 자산 데이터 버전입니다.');
  if (!validId(data.datasetId) || !Number.isSafeInteger(data.revision) || data.revision < 0
    || !Array.isArray(data.categories) || !Array.isArray(data.assets) || !Array.isArray(data.snapshots)) {
    throw new Error('자산 파일의 데이터 구조가 올바르지 않습니다.');
  }

  const categoryIds = new Set();
  const categoryNames = new Set();
  for (const category of data.categories) {
    if (!validId(category?.id) || !validName(category.name) || !Object.hasOwn(groups, category.group)
      || categoryIds.has(category.id) || categoryNames.has(category.name)) {
      throw new Error('자산 종류가 잘못되었거나 중복되었습니다.');
    }
    categoryIds.add(category.id);
    categoryNames.add(category.name);
  }

  const assetIds = new Set();
  for (const asset of data.assets) {
    if (!validId(asset?.id) || !validName(asset.name) || typeof asset.ownerId !== 'string'
      || !(Object.hasOwn(owners, asset.ownerId) || (allowLegacyJoint && asset.ownerId === 'joint'))
      || !categoryIds.has(asset.categoryId) || assetIds.has(asset.id)) {
      throw new Error('자산 항목이나 자산 종류 참조가 올바르지 않습니다.');
    }
    assetIds.add(asset.id);
  }

  const recorded = new Set();
  for (const record of data.snapshots) {
    if (!assetIds.has(record?.assetId)) throw new Error('등록된 자산에 속하지 않은 기록이 있습니다.');
    validateSnapshot(record, today);
    const key = `${record.assetId}/${record.asOfDate}`;
    if (recorded.has(key)) throw new Error('같은 자산과 날짜의 기록이 중복되었습니다.');
    recorded.add(key);
  }
  calculateDashboard(data, { from: '', to: today });
  return data;
}

export function reassignLegacyJointAssets(data, assignments) {
  const assets = data.assets.map(asset => {
    if (asset.ownerId !== 'joint') return asset;
    const ownerId = assignments.get(asset.id);
    if (!Object.hasOwn(owners, ownerId)) throw new Error('기존 공동 자산의 소유자를 모두 선택해 주세요.');
    return { ...asset, ownerId };
  });
  return validateDataset({ ...data, assets });
}

export function calculateDashboard(data, { owner = '', categoryIds = [], assetIds = [], from = '', to = todayInSeoul() } = {}) {
  const categories = new Map(data.categories.map(item => [item.id, item]));
  const selectedCategories = new Set(categoryIds);
  const selectedAssets = new Set(assetIds);
  const assets = new Map(data.assets
    .filter(asset => (!owner || owner === asset.ownerId)
      && (!selectedCategories.size || selectedCategories.has(asset.categoryId))
      && (!selectedAssets.size || selectedAssets.has(asset.id)))
    .map(asset => [asset.id, categories.get(asset.categoryId).group]));
  const records = data.snapshots.filter(record => assets.has(record.assetId) && record.asOfDate <= to)
    .sort((a, b) => a.asOfDate.localeCompare(b.asOfDate));
  const start = from || records[0]?.asOfDate || to;
  const dates = [...new Set([start, ...records.filter(record => record.asOfDate > start).map(record => record.asOfDate), to])];
  const latest = new Map();
  const breakdown = { savings: 0n, investment: 0n, emergency: 0n };
  let cursor = 0;
  let total = 0n;

  const points = dates.map(date => {
    while (cursor < records.length && records[cursor].asOfDate <= date) {
      const record = records[cursor++];
      const delta = BigInt(record.amountKrw) - BigInt(latest.get(record.assetId) ?? 0);
      total += delta;
      breakdown[assets.get(record.assetId)] += delta;
      latest.set(record.assetId, record.amountKrw);
    }
    if (total > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('전체 합계를 안전하게 계산할 수 있는 금액 범위를 초과했습니다.');
    return { date, total: latest.size ? Number(total) : null, count: latest.size };
  });

  const first = points[0];
  const last = points.at(-1);
  const change = first.total == null || last.total == null ? null : last.total - first.total;
  return {
    points, first, last, change,
    breakdown: Object.fromEntries(Object.entries(breakdown).map(([id, value]) => [id, Number(value)])),
    rate: change == null || !first.total ? null : change / first.total,
    assetCount: assets.size,
    lastRecord: records.at(-1)?.asOfDate ?? null,
  };
}
