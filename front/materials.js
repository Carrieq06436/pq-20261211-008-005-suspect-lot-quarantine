import {atRevision} from './api.js';
import {node, table, title} from './dom.js';
import {quarantineControls} from './quarantine.js';

const materialLabels = {board: '板材', filament: '成型材'};
const statusText = {active: '正常', sealed: '封存中', scrapped: '判废停用'};

function reservationList(lot) {
  if (!lot.reservations.length) return '—';
  return node('ul', {class: 'compact'}, lot.reservations.map(reservation =>
    node('li', {}, `${reservation.attempt} · ${reservation.quantity}`)));
}

function holdNote(lot) {
  if (lot.status === 'sealed') return node('p', {class: 'hold-note'}, `封存原因：${lot.quarantine.reason}`);
  if (lot.status === 'scrapped') {
    return node('p', {class: 'scrap-note'},
      `判废隔离 ${lot.scrapped.remaining} · ${lot.scrapped.note}`);
  }
  return '—';
}

export async function render({revision, signal, send}) {
  const {lots} = await atRevision('/api/stock', revision, signal);
  return node('section', {class: 'card'},
    title('材料台账', `版次 ${revision} · 封存批冻结余额不进入可用库存。`),
    quarantineControls(lots, send),
    table('材料余额', ['材料批', '规格', '状态', '收料', '预留', '冻结', '实际耗用', '可用', '封存/判废', '预留明细'],
      lots.map(lot => [
        lot.name, materialLabels[lot.material], statusText[lot.status], lot.received,
        lot.reserved, lot.frozen, lot.consumed, lot.available, holdNote(lot), reservationList(lot),
      ])));
}
