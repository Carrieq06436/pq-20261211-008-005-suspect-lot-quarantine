import {methods, phases} from '../workshop/catalog.js';
import {choices, inventory} from '../workshop/inventory.js';
import {assess, candidates} from '../workshop/stations.js';
import {dispatches} from '../workshop/custody.js';
import {entry} from '../workshop/rules.js';

const actions = {
  draft: ['plan', 'cancel'],
  reserved: ['start', 'cancel'],
  running: ['conclude'],
  failed: ['plan', 'cancel'],
  checking: ['inspect'],
  accepted: ['handoff'],
  delivered: [],
  canceled: [],
};

const lotStatusText = {active: '正常', sealed: '封存中', scrapped: '判废停用'};

function lotBrief(lot) {
  return {
    id: lot.id,
    status: lot.status,
    statusText: lotStatusText[lot.status],
    reason: lot.quarantine?.reason ?? null,
    sealedAt: lot.quarantine?.at ?? null,
    scrappedAt: lot.scrapped?.at ?? null,
  };
}

function summary(order, state) {
  const attempt = order.attempts.at(-1);
  const lot = attempt ? state.lots[attempt.material.lotId] : null;
  return {
    id: order.id,
    title: order.title,
    team: order.team,
    pieces: order.pieces,
    phase: order.phase,
    status: phases[order.phase],
    stationId: attempt?.stationId ?? null,
    lotId: attempt?.material.lotId ?? null,
    lotStatus: lot?.status ?? null,
    attempts: order.attempts.length,
  };
}

export function board(state) {
  const orders = Object.values(state.orders).reverse();
  const counts = Object.fromEntries(Object.keys(phases).map(phase => [phase, 0]));
  for (const order of orders) counts[order.phase]++;
  return {
    revision: state.revision,
    methods: Object.values(methods).map(({id, title}) => ({id, title})),
    counts,
    orders: orders.map(order => summary(order, state)),
    stations: Object.values(state.stations).map(({id, title, active, enabled}) => ({id, title, active, enabled})),
  };
}

export function detail(state, orderId) {
  const order = entry(state.orders, orderId, '工单');
  const method = methods[order.method];
  const attempt = order.attempts.at(-1) ?? null;
  const canPlan = actions[order.phase].includes('plan');
  const lot = attempt ? state.lots[attempt.material.lotId] : null;
  const sealedReserve = order.phase === 'reserved' && lot?.status === 'sealed';
  const availableActions = sealedReserve ? ['relot', ...actions[order.phase]] : actions[order.phase];
  const start = order.phase === 'reserved'
    ? (lot.status !== 'active'
      ? {ok: false, code: lot.status === 'scrapped' ? 'lot_scrapped' : 'lot_sealed',
        reason: lot.status === 'scrapped' ? '该材料批已判废停用，不能开始试制'
          : `材料批已封存：${lot.quarantine.reason}，请改签其他材料批或撤单`}
      : assess(state.stations[attempt.stationId], method, order.pieces, true))
    : null;
  const handoff = order.phase === 'accepted' && lot.status !== 'active'
    ? {ok: false, code: lot.status === 'scrapped' ? 'lot_scrapped' : 'handoff_sealed',
      reason: lot.status === 'scrapped' ? '该材料批已判废停用，样机不能交接'
        : `材料批 ${lot.id} 已封存：${lot.quarantine.reason}，样机暂停交接`}
    : null;
  return {
    revision: state.revision,
    ...summary(order, state),
    method: method.title,
    actions: availableActions,
    start,
    handoff,
    lot: lot ? lotBrief(lot) : null,
    checks: method.checks,
    attempt,
    stationOptions: canPlan ? candidates(state, method, order.pieces) : [],
    lotOptions: canPlan ? choices(state, method, order.pieces) : [],
    relotOptions: sealedReserve ? choices(state, method, order.pieces) : [],
  };
}

const eventLabels = {
  submitted: '提交',
  reserved: '材料预留',
  started: '开工扣料',
  made: '试制结束',
  failed: '试制失败',
  accepted: '终检通过',
  rejected: '终检退回',
  delivered: '确认交接',
  canceled: '撤单',
  lot_sealed: '材料封存',
  lot_released: '核验解封',
  lot_scrapped: '批次判废',
  lot_scrap_warning: '判废警示',
  relot: '改签材料批',
};

export function trace(state, orderId) {
  const order = entry(state.orders, orderId, '工单');
  const related = new Set(order.attempts.map(attempt => attempt.id));
  const stationEvents = Object.values(state.stations).flatMap(station =>
    station.history.filter(event => related.has(event.attemptId) || related.has(event.active))
      .map(event => ({stationId: station.id, ...event})));
  const lotStatuses = Object.fromEntries(order.attempts.map(attempt =>
    [attempt.material.lotId, state.lots[attempt.material.lotId].status]));
  return {
    revision: state.revision,
    order: summary(order, state),
    lotStatuses,
    attempts: order.attempts,
    events: order.history.map(event => ({...event, label: eventLabels[event.kind] ?? event.kind})),
    stationEvents: stationEvents.sort((a, b) => a.at.localeCompare(b.at)),
    consumption: order.attempts.reduce((sum, attempt) =>
      sum + (attempt.material.status === 'consumed' ? attempt.material.quantity : 0), 0),
  };
}

export function stock(state) {
  return {revision: state.revision, lots: inventory(state)};
}

export function transfers(state) {
  const items = dispatches(state).map(item => ({
    ...item,
    lot: lotBrief(state.lots[state.orders[item.id].attempts.at(-1).material.lotId]),
  }));
  return {revision: state.revision, items};
}

function csvCell(value) {
  let cell = String(value ?? '');
  if (/^[=+\-@\t\r\n]/u.test(cell)) cell = "'" + cell;
  return '"' + cell.replaceAll('"', '""') + '"';
}

export function traceCsv(report) {
  const header = ['版次', '工单', '样机', '尝试', '工位', '材料批', '数量', '材料状态',
    '材料批状态', '结果', '检验员', '签收编号'];
  const rows = report.attempts.map(attempt => [
    report.revision, report.order.id, report.order.title, attempt.id, attempt.stationId,
    attempt.material.lotId, attempt.material.quantity, attempt.material.status,
    lotStatusText[report.lotStatuses?.[attempt.material.lotId]] ?? '',
    attempt.status, attempt.inspection?.inspector, attempt.handoff?.receipt,
  ]);
  return [header, ...rows].map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
