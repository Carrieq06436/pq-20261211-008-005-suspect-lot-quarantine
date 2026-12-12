import {methods} from '../workshop/catalog.js';

const phaseStates = {
  draft: [null, 'canceled'],
  reserved: ['reserved'],
  running: ['running'],
  failed: ['failed', 'rejected', 'invalid', 'canceled'],
  checking: ['checking', 'invalid'],
  accepted: ['accepted', 'invalid'],
  delivered: ['delivered'],
  canceled: [null, 'canceled', 'failed', 'rejected', 'invalid'],
};
const stockStates = {
  reserved: 'held',
  running: 'consumed',
  failed: 'consumed',
  checking: 'consumed',
  rejected: 'consumed',
  accepted: 'consumed',
  delivered: 'consumed',
  invalid: 'consumed',
  canceled: 'released',
};
const terminal = ['failed', 'rejected', 'invalid'];
const lotStatuses = ['active', 'sealed', 'scrapped'];

function check(condition, detail) {
  if (!condition) throw new Error('工单台账一致性错误 ' + detail);
}

function attemptIndex(floor) {
  const active = new Map();
  const hold = new Map();
  const consumed = new Map();
  const receipts = new Set();
  for (const [id, order] of Object.entries(floor.orders)) {
    const method = methods[order.method];
    check(order.id === id && method && Number.isInteger(order.pieces), id);
    const last = order.attempts.at(-1);
    check(phaseStates[order.phase]?.includes(last?.status ?? null), id + ' 工单阶段');
    order.attempts.forEach((attempt, index) => {
      const key = id + '/' + (index + 1);
      const {material, inspection, handoff} = attempt;
      const lot = floor.lots[material.lotId];
      const isTerminal = terminal.includes(attempt.status)
        || (attempt.status === 'canceled' && attempt !== last);
      check(attempt.id === key && (attempt === last || isTerminal), key + ' 尝试顺序');
      check(floor.stations[attempt.stationId]?.methods.includes(method.id), key + ' 工位');
      check(lot?.material === method.material && material.quantity === method.unitsPerPiece * order.pieces,
        key + ' 材料');
      check(stockStates[attempt.status] === material.status, key + ' 材料状态');
      if (attempt.status === 'running') {
        check(!active.has(attempt.stationId), key + ' 工位多占');
        active.set(attempt.stationId, key);
      }
      if (material.status === 'held') {
        const list = hold.get(lot.id) ?? new Map();
        list.set(key, material.quantity);
        hold.set(lot.id, list);
      } else if (material.status === 'consumed') {
        consumed.set(lot.id, (consumed.get(lot.id) ?? 0) + material.quantity);
      }
      if (['accepted', 'delivered'].includes(attempt.status)) {
        check(inspection?.passed === true, key + ' 缺合格终检');
      }
      if (attempt.status === 'rejected') {
        check(inspection?.passed === false, key + ' 缺退回终检');
      }
      if (attempt.status === 'invalid') {
        check(lot.status === 'scrapped', key + ' 判废失效缺少批次判废事实');
      }
      if (attempt.status === 'delivered') {
        check(handoff?.pieces === order.pieces && !receipts.has(handoff.receipt), key + ' 签收冲突');
        receipts.add(handoff.receipt);
      } else {
        check(!handoff, key + ' 提前交接');
      }
    });
  }
  return {hold, consumed, active};
}

export function checkFloor(floor) {
  const {hold, consumed, active} = attemptIndex(floor);
  for (const [id, station] of Object.entries(floor.stations)) {
    check(station.id === id && station.active === (active.get(id) ?? null), id + ' 占用不一致');
  }
  for (const [id, lot] of Object.entries(floor.lots)) {
    check(lotStatuses.includes(lot.status), id + ' 封存状态无效');
    check(Array.isArray(lot.history), id + ' 封存台账缺失');
    if (lot.status === 'sealed') {
      check(lot.quarantine?.at && !lot.quarantine.scrappedAt, id + ' 封存记录缺失');
    }
    if (lot.status === 'scrapped') {
      check(lot.quarantine?.scrappedAt && lot.scrapped?.at, id + ' 判废记录缺失');
    }
    const holds = hold.get(id) ?? new Map();
    const balance = Object.entries(lot.reserved);
    check(lot.id === id && balance.length === holds.size, id + ' 预留条目');
    check(balance.every(([key, quantity]) => holds.get(key) === quantity), id + ' 预留数量');
    check(lot.consumed === (consumed.get(id) ?? 0), id + ' 实际耗用');
    const sum = balance.reduce((total, [, quantity]) => total + quantity, lot.consumed);
    check(Number.isSafeInteger(lot.received) && sum <= lot.received, id + ' 实物不足');
  }
}
