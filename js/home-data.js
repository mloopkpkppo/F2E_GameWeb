// 季節特賣官方日期：https://partner.steamgames.com/doc/marketing/upcoming_events
// 冬季時間已確認；春夏以官方日期為準，預計 10:00 PT 開始。
export const seasonalSales = [
  { name: '冬季特賣 2026', start: '2026-12-17T10:00:00-08:00', end: '2027-01-04T10:00:00-08:00' },
  {
    name: '春季特賣 2027',
    start: '2027-03-18T10:00:00-07:00',
    end: '2027-03-25T10:00:00-07:00',
    estimated: true,
  },
  {
    name: '夏季特賣 2027',
    start: '2027-06-24T10:00:00-07:00',
    end: '2027-07-08T10:00:00-07:00',
    estimated: true,
  },
];

export function saleCountdown(now = Date.now()) {
  const sale = seasonalSales.find((event) => Date.parse(event.end) > now);
  if (!sale) return null;
  const active = now >= Date.parse(sale.start);
  const target = active ? sale.end : sale.start;
  const remaining = Math.max(0, Math.ceil((Date.parse(target) - now) / 1000));
  return {
    ...sale,
    active,
    target,
    values: [
      Math.floor(remaining / 86400),
      Math.floor(remaining / 3600) % 24,
      Math.floor(remaining / 60) % 60,
      remaining % 60,
    ],
  };
}
