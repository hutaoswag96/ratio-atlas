'use strict';

const planMoney = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 0 });
const signedMoney = amount => (amount > 0 ? '+' : amount < 0 ? '−' : '') + '¥' + planMoney.format(Math.abs(amount));

let lotSeriesCache = new WeakMap();
let roundSeriesCache = new WeakMap();
let valuationCache = { key: null, rows: dailyTotalReturns };

// Total-return closes are published with a lag; the price indices arrive intraday.
// Extend the last total-return point by the price-index move so valuation can follow
// the latest close instead of waiting for the weekly snapshot rebuild.
function valuationDaily() {
 const live = typeof liveDailyPrices === 'undefined' ? [] : liveDailyPrices;
 const key = live.length + '|' + (live.at(-1)?.[0] || '');
 if (valuationCache.key === key) return valuationCache.rows;
 valuationCache.key = key;
 const anchor = dailyTotalReturns.at(-1);
 const basis = typeof dailyPriceSnapshot === 'undefined' ? null :
  dailyPriceSnapshot.find(row => row[0] === anchor?.[0]);
 const tail = [];
 if (anchor && basis) {
  for (const [day, red, growth] of live) {
   if (day <= anchor[0]) continue;
   tail.push([day, anchor[1]*red/basis[1], anchor[2]*growth/basis[2]]);
  }
 }
 valuationCache.rows = tail.length ? [...dailyTotalReturns, ...tail] : dailyTotalReturns;
 lotSeriesCache = new WeakMap();
 roundSeriesCache = new WeakMap();
 return valuationCache.rows;
}

function clearPlanPerformance() {
 setPlanPerformanceScope(null);
 $('plan-return').replaceChildren();
 $('plan-lots').replaceChildren();
 const card = $('lots-card');
 if (card) card.hidden = true;
}

function renderPlanPerformance(simulation, start, capital) {
 const series = valuationDaily();
 const daily = strategyDailySeries(rows,series,simulation,start);
 const value = daily ? daily.nav.at(-1) : simulation.nav.at(-1);
 const asof = daily ? daily.dates.at(-1) : rows[end][0];
 const gain = value-capital, rate = gain/capital;
 const noTrade = !simulation.rounds.length;
 const note = noTrade ? (simulation.orders.length ?
  '首笔已排队，现金零息。' :
  '区间内无成交，现金零息。') :
  '已卖出按成交价计，持仓按最新收盘估值。';
 $('plan-return').innerHTML = `
  <div class="plan-return-heading"><h3>模拟账户收益</h3><span>${rows[start][0]} 至 ${asof}</span></div>
  <div class="stats plan-stats">
   <div class="primary-gain"><span>累计盈亏</span><strong class="${changeClass(gain)}">${signedMoney(gain)}</strong></div>
   <div><span>累计收益率</span><strong class="${changeClass(rate)}">${rate>0?'+':''}${pct(rate)}</strong></div>
   <div><span>账户总值</span><strong>¥${planMoney.format(value)}</strong></div>
   <div><span>最大周线回撤</span><strong class="${changeClass(simulation.draw)}">${pct(simulation.draw)}</strong></div>
  </div>
  <p class="meta fine">${planMoney.format(capital)} 元起步 · 信号按 ${rows[end][0]} 周线${moreNote(note)}</p>
  ${daily?'<a class="plan-history-link" href="#linked-performance" data-performance="plan">查看该起点的收益与回撤</a>':'<p class="meta">这个起点暂时没有日度估值。</p>'}
  ${noTrade && start!==START?'<button type="button" id="full-plan">查看完整历史模拟</button>':''}`;
 const full = $('full-plan');
 if (full) full.onclick = () => {
  selectStartWeek(rows[START][0]);
  plan();
  $('plan-return').scrollIntoView({block:'start'});
 };
 setPlanPerformanceScope(daily?{...daily,start,capital,trades:simulation.trades}:null);
 renderPlanLots(simulation, start);
}

function weeklyValuationCutoff(day) {
 const time = Date.parse(day);
 const monday = time-(new Date(time).getUTCDay()+6)%7*DAY;
 // The next Friday 15:00 Beijing close: that day counts, later days wait for a weekly bar.
 return monday+11*DAY+7*3600000;
}

function calculateDrawdowns(nav, dates, initial=nav[0]) {
 let peak=initial, peakAt=0;
 let depth=0, highAt=0, lowAt=0, highValue=initial;
 const draws=nav.map((value,i)=>{
  if(value>=peak){peak=value;peakAt=i;}
  const drop=value/peak-1;
  if(drop<depth){depth=drop;highAt=peakAt;lowAt=i;highValue=peak;}
  return drop;
 });
 const recovered=depth<0?nav.findIndex((value,i)=>i>lowAt&&value>=highValue):-1;
 return {draws,depth,peak:dates[highAt],trough:dates[lowAt],recovery:dates[recovered]};
}

function lotFloat(observations,lot) {
 const firstSale=lot.fills.length?rows[lot.fills[0].i][0]:null;
 let depth=0,date=null;
 let weekDepth=0,weekDate=null,weekCount=0;
 for(const [day,close] of observations){
  if(firstSale!==null&&day>firstSale)break;
  const change=lot.qty*close/lot.cost-1;
  if(change<depth){depth=change;date=day;}
  if(weekCount<5){
   if(change<weekDepth){weekDepth=change;weekDate=day;}
   weekCount++;
  }
 }
 return {depth,date,week:{depth:weekDepth,date:weekDate}};
}

function lotHistory(round,lot) {
 const series=valuationDaily();
 const cached=lotSeriesCache.get(lot);
 if(cached)return cached;
 const first=rows[lot.i][0], last=rows[round.end??end][0], column=3+round.asset;
 const useDaily=series.at(-1)[0]>=last;
 const weeklyCloses=new Map(rows.slice(lot.i,(round.end??end)+1).map(row=>[row[0],row[column]]));
 const cutoff=weeklyValuationCutoff(last);
 const observations=useDaily?series
  .filter(([date])=>date>=first&&(round.end===undefined?Date.parse(date)<cutoff:date<=last))
  .map(row=>[row[0],weeklyCloses.get(row[0])??row[1+round.asset]]):[...weeklyCloses];
 const fills=new Map(lot.fills.map(fill=>[rows[fill.i][0],fill]));
 let remain=lot.qty,cash=0;
 const dates=observations.map(([date])=>date);
 const nav=observations.map(([date,close])=>{
  const fill=fills.get(date);
  if(fill){remain-=fill.qty;cash+=fill.proceeds;}
  return cash+remain*close;
 });
 const risk=calculateDrawdowns(nav,dates,lot.cost);
 const float=lotFloat(observations,lot);
 const points=nav.map((value,i)=>({date:dates[i],gain:value/lot.cost-1,draw:risk.draws[i]}));
 const result={points,risk,float,useDaily,through:dates.at(-1)};
 lotSeriesCache.set(lot,result);
 return result;
}

function drawdownDates(risk) {
 if(!risk.depth)return '区间内无回撤';
 return '从 '+risk.peak+' 高点到 '+risk.trough+' 谷底'+
  (risk.recovery?' · '+risk.recovery+' 收复前高':' · 区间结束时尚未收复前高');
}

function renderPlanLots(simulation, start) {
 const rounds = simulation.rounds;
 const container = $('plan-lots'), card = $('lots-card');
 if (!rounds.length) {
  container.replaceChildren();
  if (card) card.hidden = true;
  return;
 }
 if (card) card.hidden = false;
 // 外层卡片负责折叠，展开状态由静态 DOM 自己保留，重算时只记住哪些笔是打开的。
 const open = new Set([...container.querySelectorAll('.plan-lot[open]')].map(detail => detail.dataset.lot));
 const roundsHTML = rounds.map((round, index) => {
  const lotsHTML = round.lots.map((lot, slot) => {
   const id = String(lot.i);
   const {risk,useDaily,float,points}=lotHistory(round,lot);
   const lotRet=useDaily&&points.length?points.at(-1).gain:lot.ret;
   const gain = lotRet * lot.cost;
   return `<details class="plan-lot" data-lot="${id}" ${open.has(id)?'open':''}>
    <summary><span class="lot-name">第 ${slot+1} 笔 <time>${rows[lot.i][0]}</time></span>
    <span class="lot-summary-metrics"><strong class="${changeClass(gain)}">${signedMoney(gain)} <small>${gain>0?'+':''}${pct(lotRet)}</small></strong>
    <small class="lot-risk">回撤 <b>${pct(risk.depth)}</b></small>
    <small class="lot-float">浮亏 <b>${pct(float.depth)}</b></small></span></summary>
    <div class="lot-detail"></div>
   </details>`;
  }).join('');
  const rh = roundHistory(simulation, start, index);
  const roundRet = rh.points.length ? rh.points.at(-1).gain : 0;
  const live = round.end === undefined ? '<em class="lot-round-live">进行中</em>' : '';
  return `<section class="lot-round"><h4><span>第 ${index+1} 轮 · ${ASSETS[round.asset]}${live}</span><span class="lot-round-metrics">
    <span>本轮账户收益 <b class="${changeClass(roundRet)}">${roundRet>0?'+':''}${pct(roundRet)}</b></span>
    <span class="lot-risk">最大回撤 <b>${pct(rh.risk.depth)}</b></span>
    <span class="lot-float">最大浮亏 <b>${pct(rh.float.depth)}</b></span></span></h4>
    <div class="lot-grid">${lotsHTML}</div></section>`;
 }).reverse();
 const totalLots = rounds.reduce((sum,round)=>sum+round.lots.length,0);
 const lotCount = $('lots-count'); if (lotCount) lotCount.textContent = totalLots;
 const roundCount = $('lots-round-count'); if (roundCount) roundCount.textContent = rounds.length;
 const startLabel = $('lots-start'); if (startLabel) startLabel.textContent = rows[start][0] + ' 起 · ';
 container.innerHTML = roundsHTML.join('');
 for (const round of rounds) for (const lot of round.lots) {
  const detail = container.querySelector('[data-lot="'+lot.i+'"]');
  if (!detail) continue;
  const show = () => {
   const panel = detail.querySelector('.lot-detail');
   if (!detail.open || panel.childElementCount) return;
   renderLotChart(panel, round, lot);
  };
  detail.addEventListener('toggle', show);
  show();
 }
}

function renderLotChart(panel, round, lot) {
 const {points:data,risk,float,useDaily,through}=lotHistory(round,lot);
 const plots = [
  {key:'gain', label:'收益率', color:'var(--account-ink)'},
  {key:'draw', label:'回撤', color:'var(--amber)'}
 ];
 const width = Math.max(218, panel.clientWidth - 16);
 // 通栏展开时曲线横向拉长，按宽度给一点高度，避免两条曲线压成细线；窄栏仍是原来的 184。
 const height = Math.round(Math.min(268, Math.max(184, width*0.24)));
 const left = 43, right = width-9;
 const plotH = (height-64)/2, sectionStep = plotH+26;
 const duration = elapsed(through, data[0].date);
 const x = point => duration ? left + (right-left)*elapsed(point.date, data[0].date)/duration : (left+right)/2;
 let svg = '';
 for (const [section, plot] of plots.entries()) {
  const top = 12 + sectionStep * section, bottom = top + plotH;
  const values = data.map(point => point[plot.key]);
  const min = Math.min(-.005, ...values), max = Math.max(0, ...values);
  const span = max - min, y = value => bottom - (bottom-top)*(value-min)/span;
  const label = value => (100*value).toFixed(Math.abs(value)<.1?1:0)+'%';
  // 上下两图只隔 26px，贴着 0 的那条极值刻度会和邻图的 0.0% 挤在一起（如 -0.5% 与 0.0%），
  // 与 0 线不足 11px 的非零刻度直接不画。
  const zero = y(0);
  const marks = [...new Set([min,0,max])].filter(value => value === 0 || Math.abs(y(value) - zero) >= 11);
  for (const value of marks) {
   const yy = y(value);
   const cost = value === 0 && plot.key === 'gain';
   svg += `<path d="M${left} ${yy}H${right}" stroke="${cost?'var(--subtle)':'var(--grid)'}"${cost?' stroke-dasharray="3 3"':''}/><text x="${left-6}" y="${yy+4}" text-anchor="end">${label(value)}</text>`;
  }
  const d = data.map((point, j) => (j?'L':'M')+x(point)+' '+y(point[plot.key])).join(' ');
  svg += `<path d="${d}" fill="none" stroke="${plot.color}" stroke-width="1.7"/>`;
  if (plot.key === 'gain' && float.date) {
   const spot = data.find(point => point.date === float.date);
   if (spot) {
    const sx = x(spot), sy = y(spot.gain);
    const anchor = sx < left + 46 ? 'start' : sx > right - 46 ? 'end' : 'middle';
    svg += `<circle cx="${sx}" cy="${sy}" r="3.2" fill="var(--amber)"/><text x="${sx}" y="${sy+15}" text-anchor="${anchor}" fill="var(--amber)">最大 ${pct(float.depth)}</text>`;
   }
  }
  if (data.length === 1) svg += `<circle cx="${x(data[0])}" cy="${y(data[0][plot.key])}" r="3" fill="${plot.color}"/>`;
 }
 const tickCount = data.length === 1 ? 1 : width >= 340 && data.length > 2 ? 3 : 2;
 for (let j = 0; j < tickCount; j++) {
  const point = data[tickCount===1?0:Math.round(j*(data.length-1)/(tickCount-1))];
  const align = tickCount===1?'middle':j===0?'start':j===tickCount-1?'end':'middle';
  svg += `<text x="${x(point)}" y="${height-3}" text-anchor="${align}">${point.date}</text>`;
 }

 panel.innerHTML = `
  <p class="meta">投入 ¥${planMoney.format(lot.cost)} · ${round.end===undefined?'估值至':'卖清于'} ${through} · ${useDaily?'日度估值':'周线估值'}</p>
  <p class="meta lot-depth">高点回撤 <strong>${pct(risk.depth)}</strong> · ${drawdownDates(risk)}</p>
  <p class="meta lot-float-line">最大浮亏 <strong>${pct(float.depth)}</strong>${float.date?' · '+float.date+' 最贴近本金':''} · 买入后 5 个交易日最大浮亏 <strong>${pct(float.week.depth)}</strong>${float.week.date?'（'+float.week.date+'）':''}</p>
  <div class="lot-legends"><span>━ 收益率</span><span>━ 回撤</span><span>┈ 成本线</span></div>
  <div class="lot-chart-scroll"><svg viewBox="0 0 ${width} ${height}" role="img" aria-label="该笔买入后的收益率及回撤曲线">
   <g fill="var(--muted)" font-family="Inter, Arial, sans-serif" font-size="11">${svg}</g>
  </svg></div>`;
}

function renderRoundChart(panel, sim, base, index) {
 const {points, risk, float, invested, useDaily, through, startValue} = roundHistory(sim, base, index);
 const plots = [
  {key:'gain', label:'账户收益', color:'var(--account-ink)'},
  {key:'draw', label:'账户回撤', color:'var(--amber)'}
 ];
 const width = Math.max(218, panel.clientWidth - 16), height = 184, left = 43, right = width-9;
 const plotH = (height-64)/2, sectionStep = plotH+26;
 const duration = elapsed(through, points[0].date);
 const x = point => duration ? left + (right-left)*elapsed(point.date, points[0].date)/duration : (left+right)/2;
 let svg = '';
 for (const [section, plot] of plots.entries()) {
  const top = 12 + sectionStep * section, bottom = top + plotH;
  const values = points.map(point => point[plot.key]);
  const min = Math.min(-.005, ...values), max = Math.max(0, ...values);
  const span = max - min, y = value => bottom - (bottom-top)*(value-min)/span;
  const label = value => (100*value).toFixed(Math.abs(value)<.1?1:0)+'%';
  // 上下两图只隔 26px：贴着 0 线的极值刻度（如 -12% 与 0.0%）彼此不足 11px，直接不画，避免叠字。
  const zero = y(0);
  const marks = [...new Set([min,0,max])].filter(value => value === 0 || Math.abs(y(value) - zero) >= 11);
  for (const value of marks) {
   const yy = y(value);
   const base0 = value === 0 && plot.key === 'gain';
   svg += `<path d="M${left} ${yy}H${right}" stroke="${base0?'var(--subtle)':'var(--grid)'}"${base0?' stroke-dasharray="3 3"':''}/><text x="${left-6}" y="${yy+4}" text-anchor="end">${label(value)}</text>`;
  }
  svg += `<path d="${points.map((point, j) => (j?'L':'M')+x(point)+' '+y(point[plot.key])).join(' ')}" fill="none" stroke="${plot.color}" stroke-width="1.7"/>`;
  if (plot.key === 'gain' && float.date) {
   const spot = points.find(point => point.date === float.date);
   if (spot) {
    const sx = x(spot), sy = y(spot.gain);
    const anchor = sx < left + 52 ? 'start' : sx > right - 52 ? 'end' : 'middle';
    svg += `<circle cx="${sx}" cy="${sy}" r="3.2" fill="var(--amber)"/><text x="${sx}" y="${sy+15}" text-anchor="${anchor}" fill="var(--amber)">最大 ${pct(float.depth)}</text>`;
   }
  }
 }
 const tickCount = points.length === 1 ? 1 : width >= 340 && points.length > 2 ? 3 : 2;
 for (let j = 0; j < tickCount; j++) {
  const point = points[tickCount===1?0:Math.round(j*(points.length-1)/(tickCount-1))];
  const align = tickCount===1?'middle':j===0?'start':j===tickCount-1?'end':'middle';
  svg += `<text x="${x(point)}" y="${height-3}" text-anchor="${align}">${point.date}</text>`;
 }
 panel.innerHTML = `
  <p class="meta">本轮投入 ¥${planMoney.format(invested)} · 起步账户 ¥${planMoney.format(startValue)} · ${useDaily?'日度估值':'周线估值'} · ${sim.rounds[index].end===undefined?'截至 '+through:'卖清于 '+through}</p>
  <p class="meta lot-depth">账户最大回撤 <strong>${pct(risk.depth)}</strong> · ${drawdownDates(risk)}</p>
  <p class="meta lot-float-line">最大浮亏 <strong>${pct(float.depth)}</strong>${float.date?' · '+float.date+' 账户最低':''} · 相对本轮起步账户</p>
  <div class="lot-legends"><span>━ 账户收益</span><span>━ 账户回撤</span><span>┈ 起步线</span></div>
  <div class="lot-chart-scroll"><svg viewBox="0 0 ${width} ${height}" role="img" aria-label="本轮账户收益与回撤曲线">
   <g fill="var(--muted)" font-family="Inter, Arial, sans-serif" font-size="11">${svg}</g>
  </svg></div>`;
}

function roundHistory(sim, base, index) {
 const series = valuationDaily();
 let map = roundSeriesCache.get(sim);
 if (!map) { map = new Map(); roundSeriesCache.set(sim, map); }
 if (map.has(index)) return map.get(index);
 const round = sim.rounds[index], first = round.start, last = round.end ?? end;
 const useDaily = series.at(-1)[0] >= rows[last][0];
 const cutoff = weeklyValuationCutoff(rows[last][0]);
 const dates = [], nav = [];
 if (useDaily) {
  let week = first;
  for (const [date, red, growth] of series) {
   if (date < rows[first][0]) continue;
   if (round.end === undefined ? Date.parse(date) >= cutoff : date > rows[last][0]) break;
   while (week < last && rows[week+1][0] <= date) week++;
   const {cash, side, units} = sim.positions[week - base];
   dates.push(date);
   nav.push(cash + (side === null ? 0 : units * (side === 0 ? red : growth)));
  }
 } else {
  for (let i = first; i <= last; i++) { dates.push(rows[i][0]); nav.push(sim.nav[i - base]); }
 }
 const risk = calculateDrawdowns(nav, dates, nav[0]);
 let depth = 0, date = null;
 nav.forEach((value, i) => {
  const change = value / nav[0] - 1;
  if (change < depth) { depth = change; date = dates[i]; }
 });
 const points = nav.map((value, i) => ({date: dates[i], gain: value / nav[0] - 1, draw: risk.draws[i]}));
 const invested = round.lots.reduce((sum, lot) => sum + lot.cost, 0);
 const result = {points, risk, float: {depth, date}, invested, startValue: nav[0], useDaily, through: dates.at(-1)};
 map.set(index, result);
 return result;
}

function strategyDailySeries(weeks, daily, simulation, start) {
 const last = start + simulation.positions.length - 1;
 const lastDate = weeks[last][0];
 // Value the current incomplete week up to the next Friday close, but wait for that
 // weekly bar before replaying any queued trades or showing later dates.
 const unverifiedFriday = weeklyValuationCutoff(lastDate);
 const dates = [], nav = [];
 let week = start;
 for (const [date, red, growth] of daily) {
  if (date < weeks[start][0]) continue;
  if (Date.parse(date) >= unverifiedFriday) break;
  while (week < last && weeks[week+1][0] <= date) week++;
  const {cash,side,units} = simulation.positions[week-start];
  const dayValue = cash + (side===null?0:units*(side===0?red:growth));
  dates.push(date);
  nav.push(date===weeks[week][0]?simulation.nav[week-start]:dayValue);
 }
 return dates.length ? {dates,nav} : null;
}
