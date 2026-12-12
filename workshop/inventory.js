import {entry, requireRule} from './rules.js';

export function amounts(lot) {
  const reserved = Object.values(lot.reserved).reduce((sum, value) => sum + value, 0);
  const physical = lot.received - lot.consumed - reserved;
  const frozen = lot.status === 'sealed' ? physical : 0;
  return {
    received: lot.received,
    consumed: lot.consumed,
    reserved,
    frozen,
    available: lot.status === 'active' ? physical : 0,
  };
}

export function assessLot(lot, method, pieces) {
  const quantity = method.unitsPerPiece * pieces;
  const {available, frozen} = amounts(lot);
  if (lot.material !== method.material) {
    return {ok: false, code: 'material_mismatch', reason: '该用料与试制工艺不匹配', quantity, available};
  }
  if (lot.status === 'sealed') {
    return {ok: false, code: 'lot_sealed', reason: '该材料批封存中，禁止新备料选用', quantity, available, frozen};
  }
  if (lot.status === 'scrapped') {
    return {ok: false, code: 'lot_scrapped', reason: '该材料批已判废停用', quantity, available};
  }
  if (available < quantity) {
    return {ok: false, code: 'stock_short', reason: '该批材料可用量不足', quantity, available};
  }
  return {ok: true, quantity, available};
}

export function reserve(state, attempt, method, lotId, pieces) {
  const lot = entry(state.lots, lotId, '材料批');
  const decision = assessLot(lot, method, pieces);
  requireRule(decision.ok, decision.code, decision.reason, 409, {available: decision.available});
  requireRule(!Object.hasOwn(lot.reserved, attempt), 'duplicate_hold', '本次尝试已有材料预留', 409);
  lot.reserved[attempt] = decision.quantity;
  return {lotId, quantity: decision.quantity, status: 'held'};
}

export function settle(state, attempt, material, disposition) {
  const lot = entry(state.lots, material.lotId, '材料批');
  requireRule(material.status === 'held' && lot.reserved[attempt] === material.quantity,
    'hold_mismatch', '材料预留与当前试制记录不一致', 409);
  delete lot.reserved[attempt];
  if (disposition === 'consumed') lot.consumed += material.quantity;
  material.status = disposition;
}

export function choices(state, method, pieces) {
  return Object.values(state.lots)
    .filter(lot => lot.material === method.material)
    .map(lot => ({id: lot.id, name: lot.name, ...assessLot(lot, method, pieces)}));
}

export function inventory(state) {
  return Object.values(state.lots).map(lot => ({
    id: lot.id,
    name: lot.name,
    material: lot.material,
    status: lot.status,
    quarantine: lot.quarantine,
    scrapped: lot.scrapped,
    history: lot.history,
    ...amounts(lot),
    reservations: Object.entries(lot.reserved).map(([attempt, quantity]) => ({attempt, quantity})),
  }));
}
