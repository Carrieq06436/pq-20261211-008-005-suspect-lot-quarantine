import {methods} from './catalog.js';
import {assessLot, reserve, settle} from './inventory.js';
import {entry, notice, requireRule, text, Rejected} from './rules.js';

const openPhases = ['reserved', 'running', 'checking', 'accepted'];

function lotOrders(state, lotId) {
  return Object.values(state.orders).filter(order => {
    const attempt = order.attempts.at(-1);
    return attempt && attempt.material.lotId === lotId && openPhases.includes(order.phase);
  });
}

function warnConsumers(state, lot, at, note) {
  for (const order of Object.values(state.orders)) {
    const touched = order.attempts.some(attempt => attempt.material.lotId === lot.id);
    if (touched) notice(order, 'lot_scrap_warning', at, {lotId: lot.id, note});
  }
}

export function sealLot(state, input, at) {
  const lot = entry(state.lots, input.lotId, '材料批');
  const reason = text(input.reason, '封存原因', 160);
  requireRule(lot.status !== 'scrapped', 'lot_scrapped', '该材料批已判废停用，不能再封存', 409);
  requireRule(lot.status !== 'sealed', 'lot_sealed', '该材料批已在封存中', 409);
  lot.status = 'sealed';
  lot.quarantine = {reason, at, releasedAt: null, scrappedAt: null};
  lot.history.push({kind: 'sealed', at, reason});
  for (const order of lotOrders(state, lot.id)) {
    notice(order, 'lot_sealed', at, {lotId: lot.id, reason});
  }
  return {lotId: lot.id};
}

export function releaseLot(state, input, at) {
  const lot = entry(state.lots, input.lotId, '材料批');
  const note = text(input.note, '核验说明', 160);
  requireRule(lot.status === 'sealed', 'lot_not_sealed', '只有封存中的材料批可以核验解封', 409);
  lot.status = 'active';
  lot.quarantine.releasedAt = at;
  lot.quarantine.releaseNote = note;
  lot.history.push({kind: 'released', at, note});
  for (const order of lotOrders(state, lot.id)) {
    notice(order, 'lot_released', at, {lotId: lot.id, note});
  }
  return {lotId: lot.id};
}

export function scrapLot(state, input, at) {
  const lot = entry(state.lots, input.lotId, '材料批');
  const note = text(input.note, '判废说明', 160);
  requireRule(lot.status === 'sealed', 'lot_not_sealed', '只有封存中的材料批可以判废停用', 409);
  const busy = lotOrders(state, lot.id).filter(order => order.phase === 'running');
  requireRule(busy.length === 0, 'lot_in_trial',
    '仍有试制中的工单使用该批，请先办结试次再判废', 409,
    {orders: busy.map(order => order.id)});
  const remaining = lot.received - lot.consumed
    - Object.values(lot.reserved).reduce((sum, value) => sum + value, 0);
  for (const order of lotOrders(state, lot.id)) {
    const attempt = order.attempts.at(-1);
    if (order.phase === 'reserved') {
      settle(state, attempt.id, attempt.material, 'released');
      attempt.status = 'canceled';
      attempt.closedAt = at;
      order.phase = order.attempts.length > 1 ? 'failed' : 'draft';
      notice(order, 'lot_scrapped', at, {lotId: lot.id, note, disposition: 'released'});
    } else {
      attempt.status = 'invalid';
      order.phase = 'failed';
      notice(order, 'lot_scrapped', at, {lotId: lot.id, note, disposition: 'invalid'});
    }
  }
  warnConsumers(state, lot, at, note);
  lot.status = 'scrapped';
  lot.quarantine.scrappedAt = at;
  lot.scrapped = {at, note, remaining};
  lot.history.push({kind: 'scrapped', at, note, remaining});
  return {lotId: lot.id};
}

export function assertStartable(lot) {
  if (lot.status === 'sealed') {
    throw rejected('lot_sealed', '该材料批已封存，请改签到其他材料批或撤单', 409);
  }
  if (lot.status === 'scrapped') {
    throw rejected('lot_scrapped', '该材料批已判废停用，不能开始试制', 409);
  }
}

export function assertHandoff(lot) {
  if (lot.status === 'sealed') {
    throw rejected('handoff_sealed',
      `材料批 ${lot.id} 已封存：${lot.quarantine.reason}，样机暂停交接`, 409,
      {reason: lot.quarantine.reason});
  }
  if (lot.status === 'scrapped') {
    throw rejected('lot_scrapped', '该材料批已判废停用，样机不能交接', 409);
  }
}

function rejected(code, message, status, details = null) {
  return new Rejected(code, message, status, details);
}

export function relot(state, order, input, at) {
  const current = order.attempts.at(-1);
  const source = entry(state.lots, current.material.lotId, '材料批');
  requireRule(source.status === 'sealed', 'lot_not_sealed',
    '只有封存批上的预留允许改签到其他材料批', 409);
  const target = entry(state.lots, input.lotId, '材料批');
  const method = methods[order.method];
  const decision = assessLot(target, method, order.pieces);
  requireRule(decision.ok, decision.code, decision.reason, 409, {available: decision.available});
  const fromLotId = source.id;
  settle(state, current.id, current.material, 'released');
  const material = reserve(state, current.id, method, target.id, order.pieces);
  current.material = material;
  notice(order, 'relot', at, {attemptId: current.id, fromLotId, lotId: target.id});
}
