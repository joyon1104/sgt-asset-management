import { newDataset, shiftMonths, todayInSeoul } from './model.js';

export function sampleDataset() {
  const data = newDataset('sample');
  const assets = [
    ['gayeong-deposit', '정기예금', 'gayeong', 'savings', [11.2, 11.8, 12.1, 12.7, 13.4, 14.1, 14.8]],
    ['household-savings', '생활비 저축 통장', 'seongmin', 'savings', [12.9, 13.5, 14.2, 15.4, 16.3, 18.6, 19.6]],
    ['seongmin-stock', '주식 계좌', 'seongmin', 'stocks', [9.2, 9.8, 10.9, 9.2, 10.7, 11.4, 12.5]],
    ['gayeong-pension', '연금저축 계좌', 'gayeong', 'pension', [5.8, 6.3, 6.5, 6.8, 7.2, 7.8, 8.2]],
    ['seongmin-irp', '퇴직연금 계좌', 'seongmin', 'irp', [6.3, 6.5, 6.9, 7.2, 7.6, 9.3, 10.3]],
    ['household-emergency', '비상금 통장', 'gayeong', 'emergency', [6.8, 6.8, 7.2, 7.2, 7.8, 8.2, 9.4]],
  ];
  const today = todayInSeoul();
  for (const [id, name, ownerId, categoryId, amounts] of assets) {
    data.assets.push({ id, name, ownerId, categoryId });
    amounts.forEach((amount, index) => data.snapshots.push({
      assetId: id, asOfDate: shiftMonths(today, index - amounts.length + 1),
      amountKrw: Math.round(amount * 1_000_000),
    }));
  }
  return data;
}
