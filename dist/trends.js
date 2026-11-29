'use strict';

const plotInset = { right: 13, bottom: 26 };
const pointFormat = new Intl.NumberFormat('zh-CN', {
 minimumFractionDigits: 2, maximumFractionDigits: 2
});
const chartViews = [
 { plot: 'plot', tip: 'plot-tip', selection: 'ratio-selection', top: 43, index: false },
 { plot: 'index-plot', tip: 'index-tip', selection: 'index-selection', top: 15, index: true }
];

let trendRange, markedDay, dragSelection;
let trendQuotes, trendDates, trendBands, tradeWeeks;
let trendDaily, planDaily, dailyWindow, hoverDay = null;
// 买卖点总开关（默认开）：主图、指数图、收益回撤图共用，方便在 ALL 跨度下看净曲线。
let showTrades = true;
let activePreset = 0, activeCalendarYear = '';

function keepBetween(value, low, high) {
 return Math.max(low, Math.min(high, value));
}

function setTrendRange(first, last, options = {}) {
 trendRange = { first, last };
 markedDay = keepBetween(options.mark ?? last, first, last);
 activePreset = options.preset ?? null;
 activeCalendarYear = options.year ?? '';
 hoverDay = null;
 for (const view of chartViews) $(view.tip).hidden = true;
 syncTrendControls();
 renderTrendCharts();
}

function chooseRecent(months) {
 const last = trendDates.length - 1;
 if (!months) { setTrendRange(0, last, { preset: 0 }); return; }
 const today = new Date(trendDates[last]);
 const target = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth()-months, 1));
 const monthEnd = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth()+1, 0));
 target.setUTCDate(Math.min(today.getUTCDate(), monthEnd.getUTCDate()));
 const first = trendDates.findIndex(day=>day>=target.toISOString().slice(0,10));
 setTrendRange(first, last, { preset: months });
}

function chooseYear(year) {
 const first = trendDates.findIndex(day=>day.startsWith(year));
 const last = trendDates.findLastIndex(day=>day.startsWith(year));
 if (first !== -1) setTrendRange(first, last, { year });
}

function syncTrendControls() {
 const { first, last } = trendRange;
 const count = last - first + 1;
 $('chart-from').value = trendDates[first];
 $('chart-to').value = trendDates[last];
 const yearSelect = $('chart-year');
 const presets = { 1: '近一月', 12: '近一年', 36: '近三年', 0: '全历史' };
 if (yearSelect.options[0]) yearSelect.options[0].textContent = presets[activePreset] ?? '自定义';
 yearSelect.value = activeCalendarYear;
 $('chart-range-status').textContent = trendDates[first] + ' → ' + trendDates[last] + ' · ' + count + ' 个交易日';
 for (const button of $('ranges').querySelectorAll('button')) {
  button.setAttribute('aria-pressed', Number(button.dataset.n) === activePreset);
 }
 $('zoom-in').disabled = count <= 2;
 $('zoom-out').disabled = count === trendDates.length;
 $('pan-back').disabled = first === 0;
 $('pan-forward').disabled = last === trendDates.length - 1;
 const cursor = $('cursor');
 cursor.min = first;
 cursor.max = last;
 cursor.disabled = first === last;
 cursor.value = markedDay;
}

function refreshTrendCharts() {
 trendDaily = strategyDailySeries(rows,valuationDaily(),model,START);
 tradeWeeks = new Map(model.trades.map(trade=>[rows[trade.i][0],trade.i]));
 refreshTrendQuotes(true);
}

function refreshTrendQuotes(force=false) {
 const quotes = dailyChartQuotes();
 if (!force && quotes.length===trendQuotes.length && quotes.every((row,i)=>
  row.every((v,j)=>v===trendQuotes[i][j]))) return;
 const previousDates = trendDates;
 const latestWasSelected = trendRange && markedDay===trendRange.last;
 const from = trendRange && previousDates[trendRange.first];
 const to = trendRange && previousDates[trendRange.last];
 const marked = trendRange && previousDates[markedDay];
 trendQuotes = quotes;
 trendDates = quotes.map(row=>row[0]);
 const years = [...new Set(trendDates.map(day=>day.slice(0,4)))].reverse();
 trendBands = new Map();
 for (let i=START;i<=end;i++) {
  const year=rows[i][0].slice(0,4);
  if (!trendBands.has(year)) trendBands.set(year,bars[i]);
 }
 for (const year of years) {
  if (trendBands.has(year)) continue;
  const history = rows.filter(row=>row[0]<year+'-01-01').map(row=>row[2]/row[1]).sort((a,b)=>a-b);
  trendBands.set(year,{low:quantile(history,.2),high:quantile(history,.8)});
 }
 const limited = bandOverride && bandOverride.scope==='current' ? trendDates.at(-1).slice(0,4) : null;
 if (bandOverride) for (const year of years) {
  if (limited && year !== limited) continue;
  trendBands.set(year,{low:bandOverride.low,high:bandOverride.high});
 }
 $('chart-year').replaceChildren(new Option('全历史', ''), ...years.map(year => new Option(year + ' 年', year)));
 for (const input of [$('chart-from'), $('chart-to')]) {
  input.min = trendDates[0];
  input.max = trendDates.at(-1);
 }
 if (activePreset !== null) chooseRecent(activePreset);
 else if (activeCalendarYear) chooseYear(activeCalendarYear);
 else {
  const first = Math.max(0,trendDates.findIndex(day=>day>=from));
  const last = Math.max(first,trendDates.findLastIndex(day=>day<=to));
  setTrendRange(first,last,{mark:latestWasSelected?last:trendDates.indexOf(marked)});
 }
}

function moveTrendWindow(direction) {
 const { first, last } = trendRange;
 const distance = last - first;
 const next = keepBetween(first + direction * Math.max(1, Math.round((distance + 1) / 2)), 0, trendDates.length - 1 - distance);
 setTrendRange(next, next + distance, { mark: markedDay + next - first });
}

function zoomTrendWindow(inward) {
 const { first, last } = trendRange;
 const count = last - first + 1;
 const size = inward ? Math.max(2, Math.floor(count * .65)) : Math.min(trendDates.length, Math.ceil(count / .65));
 const anchor = hoverDay ?? markedDay;
 const position = count > 1 ? (anchor - first) / (count - 1) : .5;
 const next = keepBetween(Math.round(anchor - (size - 1) * position), 0, trendDates.length - size);
 setTrendRange(next, next + size - 1, { mark: anchor });
}

function showTradeWeek(week) {
 const day = trendDates.indexOf(rows[week][0]);
 const { first, last } = trendRange;
 if (day < first || day > last) {
  const distance = last - first;
  const start = keepBetween(day - Math.floor(distance / 2), 0, trendDates.length - 1 - distance);
  setTrendRange(start, start + distance, { mark: day });
 } else selectTrendDay(day);
}

function makePlot(view) {
 const el = $(view.plot);
 const { first, last } = trendRange;
 const width = el.clientWidth, height = el.clientHeight;
 const left = parseFloat(getComputedStyle(el).getPropertyValue('--chart-axis-width'));
 const right = width - plotInset.right, base = height - plotInset.bottom;
 const times = trendDates.slice(first,last+1).map(Date.parse);
 const duration = times.at(-1) - times[0];
 const xTime = time => left + (right-left)*(duration?(time-times[0])/duration:.5);
 const x = i => xTime(times[i-first]);
 return { el, width, height, left, right, base, x, xTime, times, duration };
}

function normalizedPoint(day, column) {
 return 100 * trendQuotes[day][column] / trendQuotes[trendRange.first][column];
}

function ratioAt(day) {
 return trendQuotes[day][2]/trendQuotes[day][1];
}

function bandAt(day) {
 return trendBands.get(trendDates[day].slice(0,4));
}

function yAxis(values, preferredStep) {
 const low = Math.min(...values), high = Math.max(...values);
 const rough = (high - low || Math.max(Math.abs(high) * .04, .01)) / 4;
 const scale = 10 ** Math.floor(Math.log10(rough));
 let step = ([1, 2, 2.5, 5, 10].find(n => n * scale >= rough) || 10) * scale;
 // 比值读数量级在 0.3–0.9，默认每 0.1 一条刻线；窗口很窄时按 0.05/0.02/0.01 细化，避免只剩一两根。
 if (preferredStep) {
  const span = Math.max(1e-9, high - low);
  const finer = [preferredStep, preferredStep / 2, preferredStep / 5, preferredStep / 10]
   .find(candidate => span / candidate >= 3) || preferredStep / 10;
  step = Math.min(finer, step);
 }
 // 上下界只按数据留一点余量，不再对齐到 step 网格：
 // 累计收益最低 -20%、step 取到 500 时，向下取整会凭空多出一条 -500% 的刻度。
 const min = low - step * .18;
 const max = high + step * .18;
 const ticks = [];
 for (let n = Math.ceil(min / step - 1e-9); n <= Math.floor(max / step + 1e-9); n++) ticks.push(n * step);
 const digits = Math.min(6, Math.max(0, 1 - Math.floor(Math.log10(step))));
 return { min, max, ticks, digits };
}

// 两条指数点位相差两倍以上，用对数刻度画实际点位：垂直间距就等于比值，不必归一到 100。
const logFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 0 });

function yAxisLog(values) {
 const low = Math.min(...values), high = Math.max(...values);
 const lo = Math.log10(low), hi = Math.log10(high);
 const pad = (hi - lo) * .06 || .05;
 const min = lo - pad, max = hi + pad;
 let best = null;
 for (const steps of [[1], [1, 2], [1, 2, 5], [1, 1.5, 2, 3, 4, 5, 7], [1, 1.2, 1.5, 2, 2.5, 3, 3.5, 4, 5, 6, 7, 8], [1, 2, 3, 4, 5, 6, 7, 8, 9]]) {
  const ticks = [];
  for (let exp = Math.floor(lo) - 1; exp <= Math.ceil(hi); exp++) {
   for (const m of steps) {
    const value = m * 10 ** exp, position = Math.log10(value);
    if (position > min && position < max) ticks.push(value);
   }
  }
  if (ticks.length < 2) continue;
  const score = Math.abs(ticks.length - 5);
  if (!best || score < best.score) best = { score, ticks };
 }
 return { log: true, min, max, ticks: best ? best.ticks : [] };
}

// 比值图也用对数：0.3→0.4 是 +33%，0.7→0.8 只有 +14%，线性刻度会把上方空间放大三倍。
// 刻度值仍按 0.1 取整（读者熟悉），只是位置按对数排，间距不等正是真实涨幅的差别。
function yAxisLogRatio(values, preferredStep) {
 const axis = yAxis(values, preferredStep);
 const lo = Math.log10(Math.min(...values)), hi = Math.log10(Math.max(...values));
 const pad = Math.max((hi - lo) * .02, .002);
 const min = lo - pad, max = hi + pad;
 // 只在真实数据范围内取刻度：0.2 与 0.9 这类远在天边的整十值会把上方挤成一团。
 const ticks = axis.ticks.filter(value => Math.log10(value) > min && Math.log10(value) < max);
 return { log: true, logValue: true, min, max, ticks: ticks.length > 1 ? ticks : axis.ticks, digits: axis.digits };
}

function renderTrendCharts() {
 const { first, last } = trendRange;
 const indices = Array.from({ length: last - first + 1 }, (_, j) => first + j);
 for (const view of chartViews) {
  const p = makePlot(view);
  const series = view.index ? [
   { values: indices.map(i => trendQuotes[i][1]), color: 'var(--asset-red)' },
   { values: indices.map(i => trendQuotes[i][2]), color: 'var(--asset-blue)', dashed: true }
  ] : [
   { values: indices.map(i => bandAt(i).low), color: 'var(--low-line)', step: true, dashed: true },
   { values: indices.map(i => bandAt(i).high), color: 'var(--high-line)', step: true, dashed: true },
   { values: indices.map(i => ratioAt(i)), color: 'var(--ratio-ink)' }
  ];
  const axis = view.index ? yAxisLog(series.flatMap(line => line.values)) : yAxisLogRatio(series.flatMap(line => line.values), .1);
  const y = axis.log
   ? value => p.base - (p.base - view.top) * (Math.log10(value) - axis.min) / (axis.max - axis.min)
   : value => p.base - (p.base - view.top) * (value - axis.min) / (axis.max - axis.min);
 view.geometry = p;
 view.y = y;
 const tickText = value => axis.logValue
  ? Number(value.toFixed(axis.digits))
  : axis.log ? logFormat.format(value) : Number(value.toFixed(axis.digits));
 let svg = axis.ticks.map(value =>
  '<path d="M'+p.left+' '+y(value)+'H'+p.right+'" stroke="var(--grid)"/>'+
  '<text x="'+(p.left-7)+'" y="'+(y(value)+4)+'" text-anchor="end">'+
  tickText(value)+'</text>'
 ).join('');
  for (const line of series) {
   const d = line.values.map((value,j) => j && line.step ?
    'H'+p.x(first+j)+'V'+y(value) : (j ? 'L' : 'M')+p.x(first+j)+' '+y(value)).join(' ');
   svg += '<path d="'+d+'" stroke="'+line.color+'" fill="none" stroke-width="'+(line.step?1:1.7)+'"'+
    (line.dashed?' stroke-dasharray="5 3"':'')+'/>';
  }
  if (indices.length===1) {
   for (const line of series.filter(entry=>!entry.step)) {
    svg += '<circle cx="'+p.x(first)+'" cy="'+y(line.values[0])+'" r="3" fill="'+line.color+'"/>';
   }
  }
  svg += view.index ? indexTradeMarkers(p, y, first, last) : tradeMarkers(p, y, first, last);
  svg += trendAxisLabels(p);
  // 选中日的十字准星：竖线跟到横轴，横向虚线标出该日的取值。
  const cross = view.index
   ? '<line stroke="var(--asset-red)" stroke-dasharray="3 3" stroke-opacity=".6"/><line stroke="var(--asset-blue)" stroke-dasharray="3 3" stroke-opacity=".6"/>'
   : '<line stroke="var(--subtle)" stroke-dasharray="3 3"/>';
  p.el.setAttribute('viewBox', '0 0 '+p.width+' '+p.height);
  p.el.innerHTML = '<g font-family="Inter, Arial, sans-serif" font-size="12" fill="var(--muted)">'+svg+
   '</g><g class="h-marker" pointer-events="none">'+cross+
   '</g><g class="week-marker" pointer-events="none"><line stroke="var(--subtle)" stroke-dasharray="3 3"/>'+
   (view.index?'<circle r="3.8"/><circle r="3.8"/>':'<rect class="ratio-diamond" x="-4" y="-4" width="8" height="8"/>')+'</g>';
 }
 renderLinkedReturns();
 updateTrendReadouts(hoverDay ?? markedDay);
}

function trendAxisLabels(p) {
 const {first,last} = trendRange, count = last-first+1;
 const tickCount = Math.min(count,Math.max(2,Math.floor((p.right-p.left)/88)+1));
 let labels = '';
 for (let n=0; n<tickCount; n++) {
  const day = tickCount===1?first:Math.round(first+(last-first)*n/(tickCount-1));
  const anchor = tickCount===1?'middle':n===0?'start':n===tickCount-1?'end':'middle';
  const label = p.duration>200*DAY?trendDates[day].slice(0,7):trendDates[day].slice(5);
  labels += `<path d="M${p.x(day)} ${p.base}v4" stroke="var(--subtle)"/><text x="${p.x(day)}" y="${p.height-5}" text-anchor="${anchor}">${label}</text>`;
 }
 return labels;
}

function setPlanPerformanceScope(data) {
 planDaily=data;
 const scope=$('performance-scope');
 scope.options[1].disabled=!data;
 if(!data&&scope.value==='plan')scope.value='full';
 if(trendRange){
  renderLinkedReturns();
  updateLinkedReadout(hoverDay ?? markedDay);
 }
}

// ===== 月度 / 季度 / 年度收益矩阵 =====
// 口径：自然期间期末净值 / 上期期末净值 - 1，与该卡上方「区间累计收益」同源同算法；
// 账户首期以序列首日为起点，末期为不完整期间。
let periodView = 'month';

function periodSource() {
 const usePlan = $('performance-scope').value === 'plan' && planDaily;
 const src = usePlan ? planDaily : trendDaily;
 if (!src || !src.nav || !src.nav.length) return null;
 return {dates: src.dates, nav: src.nav, label: usePlan ? '执行单模拟' : '完整策略'};
}

function periodReturns(dates, nav, keyOf) {
 const order = [], ends = new Map();
 dates.forEach((day, i) => {
  const key = keyOf(day);
  if (!ends.has(key)) order.push(key);
  ends.set(key, nav[i]);
 });
 const returns = new Map();
 let prev = nav[0];
 for (const key of order) {
  const cur = ends.get(key);
  returns.set(key, prev ? cur / prev - 1 : 0);
  prev = cur;
 }
 return {returns, ends};
}

function periodCell(rate) {
 if (rate === undefined || rate === null) return '<td class="pcell pcell-empty">—</td>';
 const flat = Math.abs(rate) < 0.00005;
 const cls = flat ? 'pcell-flat' : rate > 0 ? 'pcell-up' : 'pcell-down';
 const sign = flat ? '' : rate > 0 ? '+' : '−';
 return '<td class="pcell '+cls+'">'+sign+(100*Math.abs(rate)).toFixed(1)+'%</td>';
}

function renderPeriodMatrix() {
 const host = $('period-matrix'), note = $('period-note');
 if (!host) return;
 const src = periodSource();
 if (!src) {
  host.innerHTML = '<p class="fine">当前账户还没有日度估值。</p>';
  if (note) note.textContent = '';
  return;
 }
 const {dates, nav, label} = src;
 const months = periodReturns(dates, nav, day => day.slice(0, 7));
 const quarters = periodReturns(dates, nav, day => day.slice(0, 4)+'-Q'+(Math.floor((Number(day.slice(5, 7))-1)/3)+1));
 const years = periodReturns(dates, nav, day => day.slice(0, 4));
 const firstYear = Number(dates[0].slice(0, 4)), lastYear = Number(dates.at(-1).slice(0, 4));
 let html = '';

 if (periodView === 'month') {
  const head = Array.from({length: 12}, (_, i) => '<th scope="col">'+(i+1)+'月</th>').join('');
  let body = '';
  for (let y = lastYear; y >= firstYear; y--) {
   let cells = '';
   for (let m = 1; m <= 12; m++) cells += periodCell(months.returns.get(y+'-'+String(m).padStart(2, '0')));
   body += '<tr><th scope="row" class="pcell-year">'+y+'</th>'+cells+periodCell(years.returns.get(String(y)))+'</tr>';
  }
  html = '<div class="matrix-scroll"><table class="period-table"><thead><tr>'+
   '<th scope="col" class="pcell-year">年份</th>'+head+'<th scope="col" class="pcell-total">全年</th>'+
   '</tr></thead><tbody>'+body+'</tbody></table></div>';
 } else {
  // 季度与年度并排：左侧看分布，右侧看逐年结果与年末账户，避免 5 列表格拉满留白。
  let quarterBody = '', yearBody = '';
  for (let y = lastYear; y >= firstYear; y--) {
   let cells = '';
   for (let q = 1; q <= 4; q++) cells += periodCell(quarters.returns.get(y+'-Q'+q));
   quarterBody += '<tr><th scope="row" class="pcell-year">'+y+'</th>'+cells+periodCell(years.returns.get(String(y)))+'</tr>';
   const end = years.ends.get(String(y));
   yearBody += '<tr><th scope="row" class="pcell-year">'+y+'</th>'+periodCell(years.returns.get(String(y)))+
    '<td class="pcell pcell-nav">'+(end === undefined ? '—' : '¥'+planMoney.format(end))+'</td></tr>';
  }
  html = '<div class="period-split">'+
   '<div class="matrix-scroll"><table class="period-table is-quarter"><thead><tr><th scope="col" class="pcell-year">年份</th>'+
    ['Q1', 'Q2', 'Q3', 'Q4'].map(q => '<th scope="col">'+q+'</th>').join('')+
    '<th scope="col" class="pcell-total">全年</th></tr></thead><tbody>'+quarterBody+'</tbody></table></div>'+
   '<div class="matrix-scroll"><table class="period-table is-year"><thead><tr>'+
    '<th scope="col" class="pcell-year">年份</th><th scope="col">年度收益</th><th scope="col">期末账户</th>'+
    '</tr></thead><tbody>'+yearBody+'</tbody></table></div>'+
   '</div>';
 }
 host.innerHTML = html;
 if (note) note.textContent = label+' · '+dates[0]+' 至 '+dates.at(-1)+' · 期末 / 期初 − 1 · 首末期间按实际区间计';
}

function bindPeriodMatrix() {
 const toggle = $('period-toggle'), panel = $('period-panel'), caret = toggle && toggle.querySelector('.period-caret');
 if (toggle && panel) {
  toggle.addEventListener('click', () => {
   const open = panel.dataset.open !== 'true';
   panel.dataset.open = open ? 'true' : 'false';
   panel.setAttribute('aria-hidden', open ? 'false' : 'true');
   toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
   if (caret) caret.textContent = open ? '▴' : '▾';
   if (open) renderPeriodMatrix();
  });
 }
 document.querySelectorAll('#period-panel .period-tabs button').forEach(button => {
  button.addEventListener('click', () => {
   periodView = button.dataset.period;
   document.querySelectorAll('#period-panel .period-tabs button').forEach(other => {
    const on = other === button;
    other.setAttribute('aria-pressed', on ? 'true' : 'false');
    other.setAttribute('aria-selected', on ? 'true' : 'false');
   });
   renderPeriodMatrix();
  });
 });
}

function renderLinkedReturns() {
 const plot = makePlot({plot:'linked-return-plot'});
 const start = trendDates[trendRange.first], endDate = trendDates[trendRange.last];
 const usePlan = $('performance-scope').value==='plan' && planDaily;
 const portfolio = usePlan?planDaily:trendDaily;
 const {dates:allDates,nav:allNav} = portfolio;
 const first = allDates.findIndex(day=>day>=start), last = allDates.findLastIndex(day=>day<=endDate);
 const period = $('linked-return-period'), worst=$('linked-worst-draw'), scrub=$('linked-day');
 const context=$('linked-return-context');
 context.textContent=(usePlan?'执行单 · '+rows[planDaily.start][0]+' 起 ¥'+planMoney.format(planDaily.capital):'完整策略 · 1 万元起')+
  ' · 收益按首日 · 回撤按高点';
 // 明细矩阵只跟账户走，与上方时间跨度无关，先算一次。
 renderPeriodMatrix();
 dailyWindow = null;
 plot.el.setAttribute('viewBox', '0 0 '+plot.width+' '+plot.height);
 const labels = trendAxisLabels(plot);
 if (first===-1 || last<first) {
  plot.el.innerHTML = '<g font-size="12" fill="var(--muted)">'+labels+'</g>';
  period.textContent = '—';
  worst.textContent = '—';
  $('linked-draw-dates').textContent = '当前账户没有覆盖所选区间的日度估值。';
  $('linked-return-readout').textContent = '日度数据截至 '+allDates.at(-1);
  scrub.disabled=true;
  return;
 }
 const dates = allDates.slice(first,last+1);
 const times = dates.map(date=>Date.parse(date));
 const nav = allNav.slice(first,last+1);
 const gains = nav.map(value=>100*(value/nav[0]-1));
 const risk = calculateDrawdowns(nav,dates);
 const draw = risk.draws.map(value=>100*value);
 const x = i => plot.xTime(times[i]);
 const upperBottom = Math.floor(plot.base*.57), lowerTop=upperBottom+27;
 const parts = [
  {values:gains, top:15, bottom:upperBottom, color:'var(--account-ink)', limit:5},
  {values:draw, top:lowerTop, bottom:plot.base, color:'var(--amber)', limit:3}
 ];
 let svg='';
 const scales=parts.map(({values,top,bottom,color,limit})=>{
  const axis=yAxis([0,...values]);
  const y=value=>bottom-(bottom-top)*(value-axis.min)/(axis.max-axis.min);
  const levels=[...new Set([...axis.ticks,0])].sort((a,b)=>a-b);
  const sparse=levels.filter((v,i)=>v===0||i===0||i===levels.length-1||levels.length<=limit);
  const grid=sparse.map(value=>{
   const yy=y(value);
   return `<path d="M${plot.left} ${yy}H${plot.right}" stroke="${value===0?'var(--subtle)':'var(--grid)'}"/>
    <text x="${plot.left-7}" y="${yy+4}" text-anchor="end">${Number(value.toFixed(2))}%</text>`;
  }).join('');
  const data=values.map((value,i)=>(i?'L':'M')+x(i).toFixed(2)+' '+y(value).toFixed(2)).join(' ');
  svg+=grid+`<path d="${data}" fill="none" stroke="${color}" stroke-width="1.8"/>`;
  return y;
 });
 if(risk.depth<0){
  const mark=dates.indexOf(risk.trough);
  svg+=`<circle cx="${x(mark)}" cy="${scales[1](draw[mark])}" r="4" fill="var(--amber)" stroke="var(--surface)"><title>最大回撤 ${risk.trough} · ${pct(risk.depth)}</title></circle>`;
 }
 const trades = showTrades ? activeTrades() : [];
 for(const trade of trades){
  const date=rows[trade.i][0], di=dates.indexOf(date);
  if(di<0) continue;
  svg+=tradeGlyph(x(di),scales[0](gains[di]),trade,date,trendDates.indexOf(date));
 }
 plot.el.innerHTML = `<g font-family="Inter, Arial, sans-serif" font-size="12" fill="var(--muted)">${svg}${labels}</g>
  <g class="linked-return-marker" pointer-events="none"><line y1="15" y2="${plot.base}" stroke="var(--subtle)" stroke-dasharray="3 3"/>
   <circle r="4" fill="var(--account-ink)" stroke="var(--surface)" stroke-width="1"/>
   <circle r="4" fill="var(--amber)" stroke="var(--surface)" stroke-width="1"/></g>`;
 dailyWindow = {plot,first,dates,times,nav,gains,draw,scales,x,allNav,trades};
 period.textContent=signedRate(gains.at(-1)/100);
 worst.textContent=pct(risk.depth);
 const coverage = dates[0]===start&&dates.at(-1)===endDate?'':'实际估值 '+dates[0]+' 至 '+dates.at(-1)+'。';
 $('linked-draw-dates').textContent=coverage+drawdownDates(risk)+'。';
 scrub.min=0;
 scrub.max=dates.length-1;
 scrub.disabled=dates.length===1;
}

function signedRate(rate) {
 return (rate>0?'+':'')+pct(rate);
}

function updateLinkedReadout(index) {
 const day = trendDates[index];
 if (!dailyWindow) return;
 const {dates,nav,gains,draw,scales,x,first,plot,allNav} = dailyWindow;
 const i = dates.indexOf(day), marker = plot.el.querySelector('.linked-return-marker');
 marker.toggleAttribute('hidden',i<0);
 const readout = $('linked-return-readout');
 if (i<0) { readout.textContent = day+' 暂无日度估值。'; return; }
 marker.setAttribute('transform','translate('+x(i)+' 0)');
 const dots=marker.querySelectorAll('circle');
 dots[0].setAttribute('cy',scales[0](gains[i]));
 dots[1].setAttribute('cy',scales[1](draw[i]));
 $('linked-day').value=i;
 const prev = allNav[first+i-1];
 const dayChange = prev===undefined?'':'<span>当日 <b>'+signedRate(nav[i]/prev-1)+'</b></span>';
 // 滑到有成交的日子，把当天动作和曲线上的记号对上号。
 const ops = (dailyWindow.trades||[]).filter(trade => rows[trade.i][0] === day)
  .map(trade => trade.kind==='buy' ? '买入'+ASSETS[trade.asset]+' 20%' : saleName(trade)+ASSETS[trade.asset]);
 const opsHtml = ops.length ? '<span class="readout-ops"><b>操作</b> '+ops.join(' · ')+'</span>' : '';
 readout.innerHTML = '<time datetime="'+day+'">'+day+'</time>'+dayChange+
  '<span>区间累计 <b>'+signedRate(gains[i]/100)+'</b></span><span>账户 <b>¥'+planMoney.format(nav[i])+'</b></span>'+
  '<span>回撤 <b>'+pct(draw[i]/100)+'</b></span>'+opsHtml;
}

function bindLinkedReturns() {
 const plot = $('linked-return-plot');
 function chooseDay(day,commit) {
  const index = trendDates.indexOf(day);
  if (index<0) return;
  if (commit) selectTrendDay(index);
  else {
   hoverDay = index;
   updateTrendReadouts(index);
  }
 }
 function pointDay(e) {
  const {plot:p,times,dates} = dailyWindow;
  return dates[closestTimeIndex(times,timeAtPointer(p,e))];
 }
 plot.onpointermove = e=>{if(dailyWindow&&e.pointerType!=='touch')chooseDay(pointDay(e),false);};
 plot.onpointerup = e=>{if(dailyWindow)chooseDay(pointDay(e),true);};
 plot.onpointerleave = ()=>{
  hoverDay = null;
  updateTrendReadouts(markedDay);
 };
 $('linked-day').oninput = e=>{if(dailyWindow)chooseDay(dailyWindow.dates[Number(e.target.value)],true);};
 $('performance-scope').onchange = ()=>{
  // 买卖点跟着账户走，三张图一起重绘
  renderTrendCharts();
  updateLinkedReadout(hoverDay ?? markedDay);
 };
 document.addEventListener('click', e=>{
  const link=e.target.closest('a[data-performance]');
  if(!link)return;
  const plan=link.dataset.performance==='plan'&&planDaily;
  $('performance-scope').value=plan?'plan':'full';
  if(plan)setTrendRange(trendDates.indexOf(rows[planDaily.start][0]),trendDates.length-1);
  else if(link.dataset.performance==='all')chooseRecent(0);
  else {
   renderLinkedReturns();
   updateLinkedReadout(hoverDay ?? markedDay);
  }
 });
}

function bindTradeToggle() {
 const toggle = $('trade-toggle');
 if (!toggle) return;
 toggle.addEventListener('click', () => {
  showTrades = !showTrades;
  toggle.setAttribute('aria-pressed', showTrades ? 'true' : 'false');
  toggle.textContent = showTrades ? '买卖点' : '已隐藏买卖点';
  renderTrendCharts();
 });
}

function activeTrades() {
 const plan = $('performance-scope').value === 'plan' && planDaily;
 return (plan ? planDaily.trades : model.trades) || [];
}

// 三张图共用的记号：买入实心圆（按资产着色），卖一半空心 ▽、卖清实心 ▼。
function tradeGlyph(cx, cy, trade, date, day) {
 const label = date + ' ' + ASSETS[trade.asset] + ' ' + (trade.kind === 'buy' ? '买入' : saleName(trade));
 // 直接落在彩色曲线上，必须带白底光晕，否则同色记号会整条线隐形。
 if (trade.kind === 'buy') {
  const color = trade.asset ? 'var(--asset-blue)' : 'var(--asset-red)';
  return '<g data-day="'+day+'"><title>'+label+'</title>'+
   '<circle cx="'+cx+'" cy="'+cy+'" r="5" fill="var(--surface)" fill-opacity=".9"/>'+
   '<circle cx="'+cx+'" cy="'+cy+'" r="3.2" fill="'+color+'"/></g>';
 }
 // 箭头朝下（▽ 卖一半 / ▼ 卖清），与主图一致，底边在上、顶点贴近当日点位。
 const full = trade.part === 1, tri = 'M'+(cx-5.2)+' '+(cy-13)+'h10.4l-5.2 8.4Z';
 return '<g data-day="'+day+'"><title>'+label+'</title>'+
  '<path d="'+tri+'" fill="none" stroke="var(--surface)" stroke-width="3.6" stroke-linejoin="round"/>'+
  '<path d="'+tri+'" fill="'+(full?'var(--amber)':'var(--surface)')+'" stroke="var(--amber)" stroke-width="1.3" stroke-linejoin="round"/></g>';
}

// 指数图：买/卖红利落在红利曲线，买/卖创业板落在创业板曲线。
function indexTradeMarkers(plot, y, first, last) {
 if (!showTrades) return '';
 let svg = '';
 for (const trade of activeTrades()) {
  const date = rows[trade.i][0];
  if (date < trendDates[first] || date > trendDates[last]) continue;
  const day = trendDates.indexOf(date);
  if (day < 0) continue;
  svg += tradeGlyph(plot.x(day), y(trendQuotes[day][trade.asset?2:1]), trade, date, day);
 }
 return svg;
}

function tradeMarkers(plot, y, first, last) {
 if (!showTrades) return '';
 let svg = '';
 for (const trade of activeTrades()) {
  const date = rows[trade.i][0];
  if (date < trendDates[first] || date > trendDates[last]) continue;
  const day = trendDates.indexOf(date), cx = plot.x(day), cy = y(ratioAt(day));
  if (trade.kind === 'buy') {
   svg += '<circle data-day="'+day+'" cx="'+cx+'" cy="'+cy+'" r="3.7" fill="'+
    (trade.asset?'var(--asset-blue)':'var(--asset-red)')+'" stroke="var(--surface)" stroke-width="1"/>';
   continue;
  }
  const full = trade.part === 1, tip = full ? 30 : 15;
  svg += '<g data-day="'+day+'"><title>'+date+' '+ASSETS[trade.asset]+' '+saleName(trade)+
   '</title><path d="M'+cx+' '+(cy-4)+'V'+tip+'" stroke="var(--amber)" stroke-opacity=".47" stroke-dasharray="2 3"/><path d="M'+(cx-4.8)+' '+(tip-8)+
   'h9.6l-4.8 8Z" stroke="var(--amber)" stroke-width="1.5" fill="'+(full?'var(--amber)':'var(--surface)')+'"/></g>';
 }
 return svg;
}

function tradesAt(day) {
 const date = trendDates[day];
 return activeTrades().filter(trade => rows[trade.i][0] === date);
}

function formatIndexPoint(day, column) {
 const value = trendQuotes[day][column], change = normalizedPoint(day, column) / 100 - 1;
 return pointFormat.format(value)+'（较首日 '+(change>0?'+':'')+pct(change)+'）';
}

function updateTrendReadouts(index) {
 const ratio = ratioAt(index), band = bandAt(index), trades = tradesAt(index);
 const day = trendDates[index], zone = dailyZone(ratio,band);
 const position = zone===null?'两线之间':ASSETS[zone]+'观察区';
 $('readout').innerHTML = '<time datetime="'+day+'">'+day+'</time>'+
  '<span>收盘比值 <b>'+f(ratio)+'</b></span><span>下线 <b>'+f(band.low)+'</b></span><span>上线 <b>'+f(band.high)+
  '</b></span><span>'+position+'</span>';
 const tradeReadout = $('trade-readout');
 tradeReadout.hidden = !trades.length;
 tradeReadout.innerHTML = trades.map(trade => '<li class="'+trade.kind+'"><strong>'+
  (trade.kind==='buy'?'买入':saleName(trade))+'</strong><span>'+ASSETS[trade.asset]+'</span></li>').join('');
 const legRed = $('index-point-red'), legBlue = $('index-point-blue');
 if (legRed) legRed.textContent = logFormat.format(trendQuotes[index][1]);
 if (legBlue) legBlue.textContent = logFormat.format(trendQuotes[index][2]);
 $('index-readout').innerHTML = '<time datetime="'+day+'">'+day+'</time>'+
  '<span><b class="red">红利</b> '+formatIndexPoint(index, 1)+'</span>'+
  '<span><b class="blue">创业板</b> '+formatIndexPoint(index, 2)+'</span>';
 for (const view of chartViews) {
  const p = view.geometry, marker = p.el.querySelector('.week-marker'), x = p.x(index);
  marker.setAttribute('transform', 'translate('+x+' 0)');
  const line = marker.querySelector('line');
  line.setAttribute('y1', view.top);
  line.setAttribute('y2', p.base);
  const values = view.index ? [trendQuotes[index][1], trendQuotes[index][2]] : [ratio];
  const cross = p.el.querySelector('.h-marker');
  if (cross) {
   const ys = values.map(value => view.y(value));
   cross.querySelectorAll('line').forEach((hLine, i) => {
    hLine.setAttribute('x1', p.left);
    hLine.setAttribute('x2', p.right);
    hLine.setAttribute('y1', ys[i]);
    hLine.setAttribute('y2', ys[i]);
   });
  }
  const diamond = marker.querySelector('.ratio-diamond');
  if (diamond) {
   diamond.setAttribute('transform', 'translate(0 '+view.y(ratio)+') rotate(45)');
   continue;
  }
  const colors = ['var(--up)','var(--blue)'];
  marker.querySelectorAll('circle').forEach((dot, i) => {
   dot.setAttribute('cy', view.y(values[i]));
   dot.setAttribute('fill', colors[i]);
  });
 }
 updateLinkedReadout(index);
}

function selectTrendDay(index) {
 markedDay = index;
 hoverDay = null;
 $('cursor').value = index;
 updateTrendReadouts(index);
}

function dayAtPointer(view, e) {
 const mark = e.target.closest?.('[data-day]');
 if (mark) return Number(mark.dataset.day);
 const p = view.geometry;
 return trendRange.first + closestTimeIndex(p.times,timeAtPointer(p,e));
}

function timeAtPointer(plot,e) {
 const x = e.clientX-plot.el.getBoundingClientRect().left;
 const fraction = keepBetween((x-plot.left)/(plot.right-plot.left),0,1);
 return plot.times[0]+fraction*plot.duration;
}

function closestTimeIndex(times,time) {
 let i=times.findIndex(value=>value>=time);
 if(i<0) i=times.length-1;
 if(i && time-times[i-1]<times[i]-time) i--;
 return i;
}

function showTrendTip(view, e, index) {
 const tip = $(view.tip), band = bandAt(index), day = trendDates[index];
 const lines = view.index ? [day, '红利 '+formatIndexPoint(index, 1), '创业板 '+formatIndexPoint(index, 2)] :
  [day+' · 收盘比值 '+f(ratioAt(index)), '观察线 '+f(band.low)+' / '+f(band.high),
   ...tradesAt(index).map(trade => (trade.kind==='buy'?'模拟买入':'模拟'+saleName(trade))+' '+ASSETS[trade.asset])];
 tip.textContent = lines.join('\n');
 tip.hidden = false;
 const r = $(view.plot).getBoundingClientRect();
 tip.style.left = keepBetween(e.clientX-r.left+12, 0, Math.max(0,r.width-tip.offsetWidth))+'px';
 tip.style.top = keepBetween(e.clientY-r.top+12, 0, Math.max(0,r.height-tip.offsetHeight))+'px';
}

function shadeSelection(first, last) {
 for (const view of chartViews) {
  const box = $(view.selection), p = view.geometry;
  box.hidden = first === null;
  if (box.hidden) continue;
  const from = p.x(first), to = p.x(last);
  box.style.left = Math.min(from,to)+'px';
  box.style.width = Math.abs(to-from)+'px';
  box.style.top = view.top+'px';
  box.style.height = p.base-view.top+'px';
 }
}

/* ---------- 触摸手势：双指缩放、单指左右平移 ---------- */
const TOUCH_MIN_DAYS = 2;
let touchGesture = null, rangeFrame = 0, rangePending = null;

function queueTrendRange(first, last) {
 rangePending = [first, last];
 if (rangeFrame) return;
 rangeFrame = requestAnimationFrame(() => {
  rangeFrame = 0;
  if (!rangePending) return;
  const [a, b] = rangePending;
  rangePending = null;
  setTrendRange(a, b, { mark: keepBetween(markedDay, a, b) });
 });
}

function touchStart(view, plot, e) {
 if (!touchGesture || touchGesture.view !== view) {
  touchGesture = { view, pts: new Map(), mode: 'pan', moved: false, vertical: false,
   startX: e.clientX, startY: e.clientY, first: trendRange.first, last: trendRange.last };
 }
 const g = touchGesture;
 g.pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
 try { plot.setPointerCapture(e.pointerId); } catch {}
 if (g.pts.size === 1) {
  g.mode = 'pan';
  g.first = trendRange.first;
  g.last = trendRange.last;
  g.startX = e.clientX;
  g.startY = e.clientY;
  g.moved = false;
  g.vertical = false;
 } else if (g.pts.size === 2) {
  const [a, b] = [...g.pts.values()];
  const p = view.geometry;
  g.mode = 'pinch';
  g.first = trendRange.first;
  g.last = trendRange.last;
  g.count = g.last - g.first + 1;
  g.distance = Math.hypot(a.x - b.x, a.y - b.y) || 1;
  const mid = (a.x + b.x) / 2 - plot.getBoundingClientRect().left;
  g.fraction = keepBetween((mid - p.left) / Math.max(1, p.right - p.left), 0, 1);
 }
}

function touchMove(view, plot, e) {
 const g = touchGesture;
 if (!g || g.view !== view || !g.pts.has(e.pointerId)) return false;
 g.pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
 const total = trendDates.length;

 if (g.mode === 'pinch' && g.pts.size >= 2) {
  if (e.cancelable) e.preventDefault();
  const [a, b] = [...g.pts.values()];
  const distance = Math.hypot(a.x - b.x, a.y - b.y) || 1;
  const count = keepBetween(Math.round(g.count * g.distance / distance), TOUCH_MIN_DAYS, total);
  const anchor = g.first + g.fraction * (g.count - 1);
  const first = keepBetween(Math.round(anchor - g.fraction * (count - 1)), 0, total - count);
  g.moved = true;
  queueTrendRange(first, first + count - 1);
  return true;
 }

 if (g.mode === 'pan') {
  const dx = e.clientX - g.startX, dy = e.clientY - g.startY;
  if (!g.moved) {
   // 纵向为主时交还给浏览器滚动页面，不拦截
   if (g.vertical || (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx) * 1.4)) { g.vertical = true; return true; }
   if (Math.abs(dx) < 6) return true;
   g.moved = true;
  }
  if (e.cancelable) e.preventDefault();
  const p = view.geometry;
  const count = g.last - g.first + 1;
  const pxPerDay = (p.right - p.left) / Math.max(1, count - 1);
  const first = keepBetween(g.first + Math.round(-dx / pxPerDay), 0, total - count);
  queueTrendRange(first, first + count - 1);
  return true;
 }
 return true;
}

function touchEnd(view, e, cancelled) {
 const g = touchGesture;

 if (!g || g.view !== view) return false;
 g.pts.delete(e.pointerId);
 try { $(view.plot).releasePointerCapture(e.pointerId); } catch {}
 if (g.pts.size === 1) {
  const rest = [...g.pts.values()][0];
  g.mode = 'pan';
  g.first = trendRange.first;
  g.last = trendRange.last;
  g.startX = rest.x;
  g.startY = rest.y;
  g.moved = true;
  g.vertical = false;
  return true;
 }
 if (g.pts.size === 0) {
  const tap = !cancelled && !g.moved && !g.vertical;
  touchGesture = null;
  if (tap) selectTrendDay(dayAtPointer(view, e));
 }
 return true;
}

/* ---------- 桌面滚轮 / 触控板：捏合缩放、左右滑动平移 ---------- */
let wheelState = null, wheelZoom = null;

function wheelTrend(view, plot, e) {
 if (!trendRange) return;
 const scale = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
 const dx = e.deltaX * scale, dy = e.deltaY * scale;
 const pinch = e.ctrlKey;
 const sideways = Math.abs(dx) > Math.abs(dy) * 1.15;
 // 竖向滚动没按修饰键时交还页面，别把整页滚动也吃掉
 if (!pinch && !sideways) return;
 if (e.cancelable) e.preventDefault();
 const total = trendDates.length;
 const { first, last } = trendRange;
 const count = last - first + 1;
 const p = view.geometry;
 const left = plot.getBoundingClientRect().left;
 const fraction = keepBetween((e.clientX - left - p.left) / Math.max(1, p.right - p.left), 0, 1);
 const now = performance.now();

 if (pinch) {
  // 触控板捏合在浏览器里就是 ctrl+wheel：deltaY 为负表示张开（放大）
  // 一次手势内累积缩放，基准固定，避免逐次取整造成漂移或迟钝
  if (!wheelZoom || wheelZoom.view !== view || now - wheelZoom.at > 180) {
   wheelZoom = { view, first, last, count, fraction, acc: 0 };
  }
  wheelZoom.at = now;
  wheelZoom.acc += dy;
  const next = keepBetween(Math.round(wheelZoom.count * Math.exp(wheelZoom.acc * .004)), TOUCH_MIN_DAYS, total);
  if (next === count) return;
  const anchor = wheelZoom.first + wheelZoom.fraction * (wheelZoom.count - 1);
  const start = keepBetween(Math.round(anchor - wheelZoom.fraction * (next - 1)), 0, total - next);
  queueTrendRange(start, start + next - 1);
  return;
 }

 // 横向滑动：按像素累积，避免零碎的小 delta 被取整吞掉
 if (!wheelState || wheelState.view !== view || now - wheelState.at > 140) {
  wheelState = { view, first, acc: 0 };
 }
 wheelState.at = now;
 const pxPerDay = Math.max(.5, (p.right - p.left) / Math.max(1, count - 1));
 wheelState.acc += dx;
 const step = Math.trunc(wheelState.acc / pxPerDay);
 if (!step) return;
 wheelState.acc -= step * pxPerDay;
 const start = keepBetween(wheelState.first + step, 0, total - count);
 queueTrendRange(start, start + count - 1);
}

function bindTrendPlot(view) {
 const plot = $(view.plot), tip = $(view.tip);
 plot.addEventListener('wheel', e => wheelTrend(view, plot, e), { passive: false });
 plot.onpointerdown = e => {
  if (e.pointerType === 'touch') { touchStart(view, plot, e); return; }
  if (e.button !== 0) return;
  const day = dayAtPointer(view, e);
  dragSelection = { day, x: e.clientX, pointer: e.pointerId };
  plot.setPointerCapture(e.pointerId);
 };
 plot.onpointermove = e => {
  if (e.pointerType === 'touch') { touchMove(view, plot, e); return; }
  const day = dayAtPointer(view, e);
  hoverDay = day;
  updateTrendReadouts(day);
  if (dragSelection?.pointer === e.pointerId) {
   tip.hidden = true;
   if (Math.abs(e.clientX-dragSelection.x)>7) shadeSelection(dragSelection.day, day);
  } else showTrendTip(view, e, day);
 };
 plot.onpointerup = e => {
  if (e.pointerType === 'touch') { touchEnd(view, e, false); return; }
  if (dragSelection?.pointer !== e.pointerId) return;
  const a = dragSelection.day, b = dayAtPointer(view, e);
  const zoom = Math.abs(e.clientX - dragSelection.x) > 7 && a !== b;
  dragSelection = null;
  shadeSelection(null);
  if (zoom) setTrendRange(Math.min(a,b), Math.max(a,b));
  else selectTrendDay(a);
 };
 plot.onpointercancel = e => {
  if (e.pointerType === 'touch') { touchEnd(view, e, true); return; }
  dragSelection = null;
  shadeSelection(null);
 };
 plot.onlostpointercapture = () => { dragSelection = null; shadeSelection(null); };
 plot.onpointerleave = () => {
  if (touchGesture?.view === view) return;
  tip.hidden = true;
  hoverDay = null;
  updateTrendReadouts(markedDay);
 };
}

function setupTrendCharts() {
 $('ranges').onclick = e => { if (e.target.matches('button[data-n]')) chooseRecent(Number(e.target.dataset.n)); };
 $('chart-year').onchange = () => {
  const year = $('chart-year').value;
  if (year) chooseYear(year); else chooseRecent(0);
 };
 $('chart-dates').onsubmit = e => {
  e.preventDefault();
  const from = $('chart-from').value, to = $('chart-to').value;
  const first = trendDates.findIndex(day => day >= from);
  const last = trendDates.findLastIndex(day => day <= to);
  if (first === -1 || last < first) {
   $('chart-range-status').textContent = '这段日期内没有日收盘数据，请调整起止日期。';
   return;
  }
  setTrendRange(first, last);
  $('chart-date-panel').open = false;
 };
 $('zoom-in').onclick = () => zoomTrendWindow(true);
 $('zoom-out').onclick = () => zoomTrendWindow(false);
 $('pan-back').onclick = () => moveTrendWindow(-1);
 $('pan-forward').onclick = () => moveTrendWindow(1);
 // 自选日期是浮层：点外部或按 Esc 收起
 document.addEventListener('click', e => {
  const panel = $('chart-date-panel');
  if (panel.open && !panel.contains(e.target)) panel.open = false;
 });
 document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && $('chart-date-panel').open) $('chart-date-panel').open = false;
 });
 $('cursor').oninput = () => selectTrendDay(Number($('cursor').value));
 const observer = new ResizeObserver(() => { if (trendRange) renderTrendCharts(); });
 bindTradeToggle();
 bindPeriodMatrix();
 bindLinkedReturns();
 observer.observe($('linked-return-plot'));
 for (const view of chartViews) {
  bindTrendPlot(view);
  observer.observe($(view.plot));
 }
 // iOS：阻止图表上的页面级双指缩放，保留我们自己的手势
 document.addEventListener('gesturestart', e => {
  if (e.target.closest?.('#plot, #index-plot')) e.preventDefault();
 }, { passive: false });
}
