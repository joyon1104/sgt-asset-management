import { formatAmount } from './model.js';

const dayMs = 86_400_000;

function displayDate(date) {
  return date.slice(5).replace('-', '.');
}

function axisLabel(amount) {
  if (amount >= 100_000_000) return `${Number((amount / 100_000_000).toPrecision(3))}억`;
  if (amount >= 10_000) return `${Number((amount / 10_000).toPrecision(3))}만`;
  return new Intl.NumberFormat('ko-KR').format(amount);
}

function axisStep(maximum) {
  const raw = Math.max(maximum / 4, 1);
  const scale = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 2.5, 5, 10].find(factor => factor * scale >= raw) * scale;
}

export function createTrendChart(canvas, tooltip) {
  const frame = canvas.parentElement;
  let points = [];
  let geometry = [];
  let active = null;

  function draw() {
    const width = frame.clientWidth;
    const height = frame.clientHeight;
    if (!width || !height || !points.length) return;

    const density = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * density);
    canvas.height = Math.round(height * density);
    const ctx = canvas.getContext('2d');
    ctx.scale(density, density);
    const { left, right, top, bottom } = { left: 53, right: width - 16, top: 20, bottom: height - 31 };
    const values = points.filter(point => point.total != null);
    const max = values.reduce((largest, point) => Math.max(largest, point.total), 0);
    const step = axisStep(max || 4);
    const ticks = Math.max(1, Math.ceil(max / step)) || 1;
    const topValue = max ? step * ticks : 4;
    const firstDay = Date.parse(points[0].date);
    const daySpan = Math.max(dayMs, Date.parse(points.at(-1).date) - firstDay);
    const getX = date => points.length === 1 ? (left + right) / 2 : left + (right - left) * (Date.parse(date) - firstDay) / daySpan;
    const getY = amount => bottom - (bottom - top) * amount / topValue;
    const shownTicks = max ? ticks : 4;

    ctx.font = '11px system-ui, sans-serif';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#647586';
    ctx.strokeStyle = '#e7eef1';
    for (let index = 0; index <= shownTicks; index++) {
      const value = topValue * index / shownTicks;
      const y = getY(value);
      ctx.fillText(axisLabel(value), left - 9, y);
      ctx.beginPath();
      ctx.moveTo(left, y);
      ctx.lineTo(right, y);
      ctx.stroke();
    }

    const labels = Math.min(points.length, width < 390 ? 4 : 7);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    const xLabels = labels === 1 ? [points[0]] : Array.from({ length: labels }, (_, index) => {
      const date = new Date(firstDay + Math.round(daySpan / dayMs * index / (labels - 1)) * dayMs);
      return { date: date.toISOString().slice(0, 10) };
    });
    for (const point of xLabels) ctx.fillText(displayDate(point.date), getX(point.date), bottom + 12);

    geometry = values.map(point => ({ ...point, x: getX(point.date), y: getY(point.total) }));
    if (!geometry.length) return;
    const first = geometry[0];
    const last = geometry.at(-1);
    const trace = () => {
      ctx.moveTo(first.x, first.y);
      for (let index = 1; index < geometry.length; index++) {
        const point = geometry[index];
        ctx.lineTo(point.x, geometry[index - 1].y);
        ctx.lineTo(point.x, point.y);
      }
    };

    const gradient = ctx.createLinearGradient(0, top, 0, bottom);
    gradient.addColorStop(0, 'rgba(21, 132, 105, .24)');
    gradient.addColorStop(1, 'rgba(21, 132, 105, .02)');
    ctx.beginPath();
    trace();
    ctx.lineTo(last.x, bottom);
    ctx.lineTo(first.x, bottom);
    ctx.closePath();
    ctx.fillStyle = gradient;
    ctx.fill();

    ctx.beginPath();
    trace();
    ctx.strokeStyle = '#138069';
    ctx.lineWidth = 2.5;
    ctx.lineJoin = 'round';
    ctx.stroke();

    const marker = active == null ? last : geometry[active];
    if (!marker) return;
    if (active != null) {
      ctx.beginPath();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = '#9abbb3';
      ctx.lineWidth = 1;
      ctx.moveTo(marker.x, top);
      ctx.lineTo(marker.x, bottom);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.beginPath();
    ctx.arc(marker.x, marker.y, 4.5, 0, 2 * Math.PI);
    ctx.fillStyle = '#138069';
    ctx.fill();
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  function show(index) {
    active = index;
    draw();
    if (index == null) {
      tooltip.hidden = true;
      return;
    }
    const point = geometry[index];
    tooltip.textContent = `${point.date} · ${formatAmount(point.total)}`;
    tooltip.hidden = false;
    tooltip.style.left = `${Math.max(2, Math.min(point.x + 10, frame.clientWidth - tooltip.offsetWidth - 2))}px`;
    tooltip.style.top = `${Math.max(4, point.y - 40)}px`;
  }

  function showPoint(event) {
    if (!geometry.length) return;
    const x = event.clientX - canvas.getBoundingClientRect().left;
    const index = geometry.findIndex(point => point.x > x);
    show(index === -1 ? geometry.length - 1 : Math.max(0, index - 1));
  }

  canvas.addEventListener('pointermove', showPoint);
  canvas.addEventListener('pointerdown', showPoint);
  canvas.addEventListener('pointerleave', () => show(null));
  new ResizeObserver(() => show(null)).observe(frame);

  return nextPoints => {
    points = nextPoints;
    geometry = [];
    show(null);
  };
}
